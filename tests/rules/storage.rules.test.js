'use strict';
const { test, before, after, describe } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
require('firebase/app').setLogLevel('silent');
const { doc, setDoc } = require('firebase/firestore');
const { ref, uploadBytes, getBytes } = require('firebase/storage');
const { PROJECT_ID, HOSTS } = require('../helpers');

const MANAGER = ['competitions.read', 'competitions.update', 'contestants.read', 'contestants.manage', 'reports.competition'];
const VERIFIER = ['competitions.read', 'contestants.read', 'submissions.read', 'payments.verify'];
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const BUCKET = `${PROJECT_ID}.appspot.com`;

let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...HOSTS.firestore, rules: fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8') },
    storage: { ...HOSTS.storage, rules: fs.readFileSync(path.join(__dirname, '../../storage.rules'), 'utf8') },
  });
  await env.clearFirestore();
  await env.clearStorage();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const base = { status: 'ACTIVE', allCompetitions: false, mfaRequired: false };
    await setDoc(doc(db, 'admins/manager'), { ...base, role: 'COMPETITION_MANAGER', permissions: MANAGER, competitionIds: ['c2'] });
    await setDoc(doc(db, 'admins/verifier'), { ...base, role: 'VERIFICATION_ADMIN', permissions: VERIFIER, competitionIds: ['c1'] });
    await setDoc(doc(db, 'voting_submissions/s1'), { competitionId: 'c1', voterUid: 'voter1', status: 'AWAITING_PAYMENT' });
    await setDoc(doc(db, 'voting_submissions/s9'), { competitionId: 'c1', voterUid: 'voter1', status: 'APPROVED' });
    await setDoc(doc(db, 'voting_submissions/s8'), { competitionId: 'c1', voterUid: 'voter1', status: 'PENDING' });
    const st = ctx.storage(BUCKET);
    await uploadBytes(ref(st, 'competitions/c1/branding/banner.png'), PNG, { contentType: 'image/png' });
    await uploadBytes(ref(st, 'receipts/c1/s0/existing.pdf'), PNG, { contentType: 'application/pdf' });
  });
});

after(async () => { await env.cleanup(); });

const store = (ctx) => ctx.storage(BUCKET);
const anon = () => store(env.unauthenticatedContext());
const as = (uid, token) => store(env.authenticatedContext(uid, token));
const voter = (uid = 'voter1') => as(uid, { firebase: { sign_in_provider: 'anonymous' } });

describe('competition & contestant images', () => {
  test('are publicly readable', async () => {
    await assertSucceeds(getBytes(ref(anon(), 'competitions/c1/branding/banner.png')));
  });

  test('public and voters cannot upload', async () => {
    await assertFails(uploadBytes(ref(anon(), 'competitions/c1/branding/logo.png'), PNG, { contentType: 'image/png' }));
    await assertFails(uploadBytes(ref(voter(), 'contestants/c1/k1/photo.png'), PNG, { contentType: 'image/png' }));
  });

  test('manager can upload approved images only within assigned competitions', async () => {
    const st = as('manager');
    await assertSucceeds(uploadBytes(ref(st, 'contestants/c2/k2/photo.png'), PNG, { contentType: 'image/png' }));
    await assertSucceeds(uploadBytes(ref(st, 'competitions/c2/branding/logo.webp'), PNG, { contentType: 'image/webp' }));
    await assertFails(uploadBytes(ref(st, 'contestants/c1/k1/photo.png'), PNG, { contentType: 'image/png' }));
  });

  test('rejects disallowed types, oversized files and unsafe names', async () => {
    const st = as('manager');
    await assertFails(uploadBytes(ref(st, 'contestants/c2/k2/x.html'), PNG, { contentType: 'text/html' }));
    await assertFails(uploadBytes(ref(st, 'contestants/c2/k2/x.png'), PNG, { contentType: 'image/svg+xml' }));
    await assertFails(uploadBytes(ref(st, 'contestants/c2/k2/big.png'), new Uint8Array(6 * 1024 * 1024), { contentType: 'image/png' }));
    await assertFails(uploadBytes(ref(st, 'contestants/c2/k2/photo.png.exe'), PNG, { contentType: 'image/png' }));
  });

  test('verification admin cannot upload contestant photos', async () => {
    await assertFails(uploadBytes(ref(as('verifier'), 'contestants/c1/k1/photo.png'), PNG, { contentType: 'image/png' }));
  });
});

describe('payment receipts', () => {
  test('the voter session that owns the submission can upload once', async () => {
    await assertSucceeds(uploadBytes(ref(voter(), 'receipts/c1/s1/receipt.pdf'), PNG, { contentType: 'application/pdf' }));
  });

  test('cannot overwrite an existing receipt', async () => {
    await assertFails(uploadBytes(ref(voter(), 'receipts/c1/s0/existing.pdf'), PNG, { contentType: 'application/pdf' }));
  });

  test('other sessions, wrong competition paths and closed submissions are rejected', async () => {
    await assertFails(uploadBytes(ref(voter('intruder'), 'receipts/c1/s1/r2.pdf'), PNG, { contentType: 'application/pdf' }));
    await assertFails(uploadBytes(ref(anon(), 'receipts/c1/s1/r3.pdf'), PNG, { contentType: 'application/pdf' }));
    await assertFails(uploadBytes(ref(voter(), 'receipts/c2/s1/r4.pdf'), PNG, { contentType: 'application/pdf' }));
    await assertFails(uploadBytes(ref(voter(), 'receipts/c1/s9/r5.pdf'), PNG, { contentType: 'application/pdf' }));
    // Once proof is submitted (PENDING) no further files can be attached to the submission.
    await assertFails(uploadBytes(ref(voter(), 'receipts/c1/s8/r8.pdf'), PNG, { contentType: 'application/pdf' }));
    await assertFails(uploadBytes(ref(voter(), 'receipts/c1/missing/r6.pdf'), PNG, { contentType: 'application/pdf' }));
    await assertFails(uploadBytes(ref(voter(), 'receipts/c1/s1/r7.zip'), PNG, { contentType: 'application/zip' }));
  });

  test('receipts are private: only scoped reviewers can read them', async () => {
    await assertFails(getBytes(ref(anon(), 'receipts/c1/s0/existing.pdf')));
    await assertFails(getBytes(ref(voter(), 'receipts/c1/s0/existing.pdf')));
    await assertFails(getBytes(ref(as('manager'), 'receipts/c1/s0/existing.pdf')));
    await assertSucceeds(getBytes(ref(as('verifier'), 'receipts/c1/s0/existing.pdf')));
  });
});
