'use strict';
/**
 * Integration tests for Phases 2 and 3 — competitions, contestants, bank accounts, public projections
 * and the public voting workflow — against the Auth, Firestore, Storage and Functions emulators.
 */
const { test, before, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { PROJECT_ID, clearFirestore, clearAuth, emulatorToken, call } = require('../helpers');

process.env.GCLOUD_PROJECT = PROJECT_ID;
process.env.FIREBASE_STORAGE_EMULATOR_HOST ||= '127.0.0.1:9199';
const fnDir = path.join(__dirname, '../../functions');
const { bootstrap } = require(path.join(fnDir, 'scripts/bootstrap-super-admin.js'));
const { context } = require(path.join(fnDir, 'scripts/_admin-context.js'));
const { getStorage } = require(require.resolve('firebase-admin/storage', { paths: [fnDir] }));

const H = 3600_000;
const iso = (ms) => new Date(ms).toISOString();
let ctx;
let bucket;
let SUPER; // super admin token with a second factor
const S = {}; // shared state

const ok = (res) => { assert.ok(res.result, `expected success, got ${JSON.stringify(res.error || res).slice(0, 400)}`); return res.result; };
const err = (res, status, re) => {
  assert.ok(res.error, `expected ${status}, got ${JSON.stringify(res).slice(0, 300)}`);
  assert.equal(res.error.status, status, res.error.message);
  if (re) assert.match(res.error.message, re);
};
const voter = (uid = 'voter-1') => emulatorToken(uid, { provider: 'anonymous' });
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

async function upload(p, contentType = 'image/png', body = PNG) {
  await bucket.file(p).save(body, { contentType, resumable: false });
  return p;
}

before(async () => {
  await clearFirestore();
  await clearAuth();
  ctx = context(PROJECT_ID);
  bucket = getStorage().bucket(`${PROJECT_ID}.appspot.com`);
  const r = await bootstrap(['--project', PROJECT_ID, '--email', 'owner@votearena.test', '--name', 'Owner'], { ...process.env, BOOTSTRAP_ADMIN_PASSWORD: 'Owner-Password-123' });
  SUPER = emulatorToken(r.admin.uid, { email: 'owner@votearena.test', secondFactor: 'totp' });
});

describe('bank accounts', () => {
  test('validates and creates platform accounts; only super admins', async () => {
    err(await call('bankAccountCreate', { bankName: 'GTBank', accountName: 'VoteArena Ltd', accountNumber: '123' }, SUPER), 'INVALID_ARGUMENT', /10-digit/);
    const a = ok(await call('bankAccountCreate', { bankName: 'GTBank', accountName: 'VoteArena Ltd', accountNumber: '0123456789', label: 'Main' }, SUPER));
    S.bankId = a.bankAccountId;
    const doc = await ctx.db.collection('bank_accounts').doc(S.bankId).get();
    assert.equal(doc.get('status'), 'ACTIVE');
    assert.equal(doc.get('scope'), 'PLATFORM');
  });

  test('platform account must be an active platform account', async () => {
    err(await call('settingsUpdate', { global: { platformBankAccountId: 'missing' } }, SUPER), 'INVALID_ARGUMENT');
    ok(await call('settingsUpdate', { global: { platformBankAccountId: S.bankId } }, SUPER));
    err(await call('bankAccountSetStatus', { bankAccountId: S.bankId, status: 'INACTIVE' }, SUPER), 'FAILED_PRECONDITION', /platform payment account/);
  });
});

describe('competitions', () => {
  test('create with validation, unique slug and uploaded branding', async () => {
    const now = Date.now();
    const base = {
      title: 'Miss Delta 2027', description: 'Beauty with purpose.', startDate: iso(now - H), endDate: iso(now + 48 * H),
      pricePerVoteMinor: 10000, minVoteQuantity: 1, maxVoteQuantity: 500, resultVisibility: 'LIVE_LEADERBOARD', categories: ['Pageant'],
    };
    err(await call('competitionCreate', { ...base, endDate: iso(now - 2 * H) }, SUPER), 'INVALID_ARGUMENT', /after the start/);
    err(await call('competitionCreate', { ...base, pricePerVoteMinor: '100' }, SUPER), 'INVALID_ARGUMENT');

    const preId = 'compDeltaPre01';
    const banner = await upload(`competitions/${preId}/branding/banner-1.png`);
    const created = ok(await call('competitionCreate', { ...base, competitionId: preId, bannerPath: banner }, SUPER));
    S.compId = created.competitionId;
    assert.equal(S.compId, preId);
    const c = (await ctx.db.collection('competitions').doc(S.compId).get()).data();
    assert.equal(c.slug, 'miss-delta-2027');
    assert.equal(c.status, 'DRAFT');
    assert.equal(c.isPublic, false);
    assert.equal(c.competitionId, S.compId);
    assert.match(c.bannerUrl, /banner-1\.png\?alt=media$/);

    err(await call('competitionCreate', base, SUPER), 'ALREADY_EXISTS', /already uses this URL/);
    err(await call('competitionCreate', { ...base, title: 'Other', bannerPath: 'competitions/elsewhere/branding/x.png' }, SUPER), 'INVALID_ARGUMENT');
  });

  test('a second competition runs independently', async () => {
    const now = Date.now();
    const r = ok(await call('competitionCreate', {
      title: 'Campus Star Awards', startDate: iso(now + 24 * H), endDate: iso(now + 72 * H), pricePerVoteMinor: 5000, resultVisibility: 'HIDDEN',
    }, SUPER));
    S.comp2Id = r.competitionId;
  });

  test('update changes fields; slug change moves the lock', async () => {
    ok(await call('competitionUpdate', { competitionId: S.comp2Id, title: 'Campus Star Awards 2027', slug: 'campus-stars-2027' }, SUPER));
    const c = (await ctx.db.collection('competitions').doc(S.comp2Id).get()).data();
    assert.equal(c.slug, 'campus-stars-2027');
    assert.equal((await ctx.db.collection('unique_keys').doc('competitionSlug:campus-star-awards').get()).exists, false);
    err(await call('competitionUpdate', { competitionId: S.comp2Id, slug: 'miss-delta-2027' }, SUPER), 'ALREADY_EXISTS');
  });
});

describe('contestants', () => {
  test('add contestants with unique numbers per competition and photo upload', async () => {
    const preId = 'contAdaPre0001';
    const photo = await upload(`contestants/${S.compId}/${preId}/photo-1.png`);
    const a = ok(await call('contestantCreate', {
      competitionId: S.compId, contestantId: preId, fullName: 'Ada Obi', contestantNumber: 1, category: 'Pageant',
      biography: 'Law student.', photoPath: photo, socialLinks: { instagram: 'instagram.com/ada' },
    }, SUPER));
    S.adaId = a.contestantId;
    S.bisiId = ok(await call('contestantCreate', { competitionId: S.compId, fullName: 'Bisi Lawal', contestantNumber: 2 }, SUPER)).contestantId;
    const dup = await call('contestantCreate', { competitionId: S.compId, fullName: 'Duplicate', contestantNumber: 1 }, SUPER);
    err(dup, 'ALREADY_EXISTS', /number 1/);
    assert.deepEqual(dup.error.details, { field: 'contestantNumber' }, 'conflict names the field for the form');
    err(await call('contestantCreate', { competitionId: S.compId, fullName: 'Wrong Cat', contestantNumber: 3, category: 'Music' }, SUPER), 'INVALID_ARGUMENT', /Category/);
    // Same person, same number, different competition: allowed and independent.
    S.adaInComp2 = ok(await call('contestantCreate', { competitionId: S.comp2Id, fullName: 'Ada Obi', contestantNumber: 1 }, SUPER)).contestantId;
    const ada = (await ctx.db.collection('contestants').doc(S.adaId).get()).data();
    assert.equal(ada.slug, 'ada-obi');
    assert.equal(ada.approvedVoteTotal, 0);
    assert.match(ada.photoUrl, /photo-1\.png/);
    const comp = (await ctx.db.collection('competitions').doc(S.compId).get()).data();
    assert.equal(comp.contestantCount, 2);
  });

  test('same name in one competition gets a distinct URL; number changes are unique', async () => {
    const twin = ok(await call('contestantCreate', { competitionId: S.compId, fullName: 'Ada Obi', contestantNumber: 3 }, SUPER)).contestantId;
    assert.equal((await ctx.db.collection('contestants').doc(twin).get()).get('slug'), 'ada-obi-2');
    err(await call('contestantUpdate', { contestantId: twin, contestantNumber: 2 }, SUPER), 'ALREADY_EXISTS');
    ok(await call('contestantUpdate', { contestantId: twin, contestantNumber: 9, fullName: 'Ada Obi Twin' }, SUPER));
    const t = (await ctx.db.collection('contestants').doc(twin).get()).data();
    assert.equal(t.contestantNumber, 9);
    assert.equal(t.slug, 'ada-obi-twin');
    assert.equal((await ctx.db.collection('unique_keys').doc(`contestantNumber:${S.compId}:3`).get()).exists, false);
    ok(await call('contestantDelete', { contestantId: twin }, SUPER)); // no votes, no submissions
    assert.equal((await ctx.db.collection('contestants').doc(twin).get()).exists, false);
  });

  test('deactivation hides from the public projection and adjusts the count', async () => {
    ok(await call('contestantSetStatus', { contestantId: S.bisiId, status: 'INACTIVE' }, SUPER));
    assert.equal((await ctx.db.collection('public_contestants').doc(S.bisiId).get()).get('isPublic'), false);
    assert.equal((await ctx.db.collection('competitions').doc(S.compId).get()).get('contestantCount'), 1);
    ok(await call('contestantSetStatus', { contestantId: S.bisiId, status: 'ACTIVE' }, SUPER));
    assert.equal((await ctx.db.collection('competitions').doc(S.compId).get()).get('contestantCount'), 2);
  });

  test('competition managers act only inside their assigned competitions', async () => {
    const m = ok(await call('adminCreate', { email: 'mgr@votearena.test', displayName: 'Manager', role: 'COMPETITION_MANAGER', competitionIds: [S.comp2Id] }, SUPER));
    const MGR = emulatorToken(m.admin.uid, { email: 'mgr@votearena.test' });
    ok(await call('contestantCreate', { competitionId: S.comp2Id, fullName: 'Chidi Eze', contestantNumber: 2 }, MGR));
    err(await call('contestantCreate', { competitionId: S.compId, fullName: 'Intruder', contestantNumber: 50 }, MGR), 'PERMISSION_DENIED');
    err(await call('contestantUpdate', { contestantId: S.adaId, fullName: 'Hacked' }, MGR), 'PERMISSION_DENIED');
    ok(await call('competitionUpdate', { competitionId: S.comp2Id, description: 'Edited by manager' }, MGR));
    err(await call('competitionUpdate', { competitionId: S.compId, description: 'nope' }, MGR), 'PERMISSION_DENIED');
    err(await call('competitionSetStatus', { competitionId: S.comp2Id, action: 'publish' }, MGR), 'PERMISSION_DENIED');
    err(await call('competitionCreate', { title: 'Mine', startDate: iso(Date.now()), endDate: iso(Date.now() + H), pricePerVoteMinor: 100 }, MGR), 'PERMISSION_DENIED');
    err(await call('competitionUpdate', { competitionId: S.comp2Id, bankAccountId: S.bankId }, MGR), 'PERMISSION_DENIED', /bank accounts/);
    err(await call('bankAccountCreate', { bankName: 'X Bank', accountName: 'Someone', accountNumber: '9876543210' }, MGR), 'PERMISSION_DENIED');
  });
});

describe('publishing and public projections', () => {
  test('publishing opens an in-window competition and exposes public data per visibility', async () => {
    const r = ok(await call('competitionSetStatus', { competitionId: S.compId, action: 'publish' }, SUPER));
    assert.equal(r.status, 'ACTIVE');
    assert.deepEqual(r.warnings, []);
    const pub = (await ctx.db.collection('public_contestants').doc(S.adaId).get()).data();
    assert.equal(pub.isPublic, true);
    assert.equal(pub.voteTotal, 0);
    assert.equal(pub.rank, 1);
    assert.equal(pub.competitionSlug, 'miss-delta-2027');
    assert.equal('approvedVoteTotal' in pub, false);

    const r2 = ok(await call('competitionSetStatus', { competitionId: S.comp2Id, action: 'publish' }, SUPER));
    assert.equal(r2.status, 'SCHEDULED', 'future start → scheduled');
    const hidden = (await ctx.db.collection('public_contestants').doc(S.adaInComp2).get()).data();
    assert.equal(hidden.isPublic, true);
    assert.equal('voteTotal' in hidden, false, 'HIDDEN visibility omits totals');
    assert.equal('rank' in hidden, false);
  });

  test('changing visibility rewrites every projection', async () => {
    ok(await call('competitionUpdate', { competitionId: S.comp2Id, resultVisibility: 'COUNTS_ONLY' }, SUPER));
    const p = (await ctx.db.collection('public_contestants').doc(S.adaInComp2).get()).data();
    assert.equal(p.voteTotal, 0);
    assert.equal('rank' in p, false);
  });

  test('money rules are frozen once voting is open', async () => {
    err(await call('competitionUpdate', { competitionId: S.compId, pricePerVoteMinor: 5000 }, SUPER), 'FAILED_PRECONDITION', /cannot be changed/);
    ok(await call('competitionUpdate', { competitionId: S.compId, description: 'Updated while live.' }, SUPER));
  });

  test('scheduled competitions can be opened early, and drafts with content cannot be deleted', async () => {
    const r = ok(await call('competitionSetStatus', { competitionId: S.comp2Id, action: 'activate' }, SUPER));
    assert.equal(r.status, 'ACTIVE');
    err(await call('competitionDelete', { competitionId: S.comp2Id }, SUPER), 'FAILED_PRECONDITION');
  });
});

describe('voting submissions', () => {
  const body = (o = {}) => ({
    competitionId: S.compId, contestantId: S.adaId, voteQuantity: 10, consent: true,
    voter: { fullName: 'Tunde Bello', phone: '0803 123 4567', email: 'tunde@example.com' }, ...o,
  });

  test('requires a session', async () => {
    err(await call('votingCreateSubmission', body()), 'UNAUTHENTICATED');
  });

  test('server computes the amount and ignores any amount sent by the browser', async () => {
    const r = ok(await call('votingCreateSubmission', body({ amountMinor: 1, pricePerVoteMinor: 1 }), voter()));
    assert.match(r.paymentReference, /^VA-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal(r.amountMinor, 100000, '10 votes × ₦100 = ₦1,000');
    assert.equal(r.voteQuantity, 10);
    assert.deepEqual(r.bankAccount, { bankName: 'GTBank', accountName: 'VoteArena Ltd', accountNumber: '0123456789' });
    S.sub = r;
    const doc = (await ctx.db.collection('voting_submissions').doc(r.submissionId).get()).data();
    assert.equal(doc.status, 'AWAITING_PAYMENT');
    assert.equal(doc.voter.phone, '+2348031234567');
    assert.equal(doc.voterUid, 'voter-1');
    assert.equal(doc.bankAccountSnapshot.accountNumber, '0123456789');
    const ada = (await ctx.db.collection('contestants').doc(S.adaId).get()).data();
    assert.equal(ada.approvedVoteTotal, 0, 'no votes are credited before approval');
  });

  test('rejects out-of-range quantities, inactive contestants and cross-competition contestants', async () => {
    err(await call('votingCreateSubmission', body({ voteQuantity: 501 }), voter()), 'INVALID_ARGUMENT', /between 1 and 500/);
    err(await call('votingCreateSubmission', body({ voteQuantity: 0 }), voter()), 'INVALID_ARGUMENT');
    err(await call('votingCreateSubmission', body({ contestantId: S.adaInComp2 }), voter()), 'INVALID_ARGUMENT', /not available/);
    ok(await call('contestantSetStatus', { contestantId: S.bisiId, status: 'INACTIVE' }, SUPER));
    err(await call('votingCreateSubmission', body({ contestantId: S.bisiId }), voter()), 'INVALID_ARGUMENT', /not available/);
    ok(await call('contestantSetStatus', { contestantId: S.bisiId, status: 'ACTIVE' }, SUPER));
    err(await call('votingCreateSubmission', body({ consent: false }), voter()), 'INVALID_ARGUMENT', /terms/);
    err(await call('votingCreateSubmission', body({ voter: { fullName: 'X Y', phone: '12345' } }), voter()), 'INVALID_ARGUMENT');
  });

  test('bank account changes do not rewrite existing payment instructions', async () => {
    ok(await call('bankAccountUpdate', { bankAccountId: S.bankId, accountName: 'VoteArena Nigeria Ltd' }, SUPER));
    const doc = (await ctx.db.collection('voting_submissions').doc(S.sub.submissionId).get()).data();
    assert.equal(doc.bankAccountSnapshot.accountName, 'VoteArena Ltd');
  });

  test('payment proof: only the owning session, receipt validated, status becomes PENDING, verifiers notified', async () => {
    const receipt = await upload(`receipts/${S.compId}/${S.sub.submissionId}/receipt.pdf`, 'application/pdf');
    err(await call('votingSubmitPayment', { submissionId: S.sub.submissionId, bankTransactionReference: 'FT123456789' }, voter('someone-else')), 'NOT_FOUND');
    err(await call('votingSubmitPayment', { submissionId: S.sub.submissionId, bankTransactionReference: 'FT123456789', receiptPath: `receipts/${S.compId}/other/receipt.pdf` }, voter()), 'INVALID_ARGUMENT');
    const r = ok(await call('votingSubmitPayment', { submissionId: S.sub.submissionId, bankTransactionReference: 'ft-123 456 789', payerName: 'Tunde Bello', receiptPath: receipt }, voter()));
    assert.equal(r.status, 'PENDING');
    const doc = (await ctx.db.collection('voting_submissions').doc(S.sub.submissionId).get()).data();
    assert.equal(doc.bankTransactionRefNormalized, 'FT123456789');
    assert.equal(doc.receiptPath, receipt);
    assert.ok(doc.submittedAt);
    err(await call('votingSubmitPayment', { submissionId: S.sub.submissionId, bankTransactionReference: 'FT999999' }, voter()), 'FAILED_PRECONDITION', /already been submitted/);
    const notes = await ctx.db.collection('notifications').where('type', '==', 'PAYMENT_SUBMITTED').get();
    assert.ok(notes.size >= 1);
    assert.match(notes.docs[0].get('body'), new RegExp(S.sub.paymentReference));
  });

  test('the same bank transaction reference cannot back two submissions', async () => {
    const second = ok(await call('votingCreateSubmission', body({ voteQuantity: 5 }), voter('voter-2')));
    err(await call('votingSubmitPayment', { submissionId: second.submissionId, bankTransactionReference: 'FT 123-456-789' }, voter('voter-2')), 'ALREADY_EXISTS', /only be used once/);
    // The voter can prove ownership with their phone number from another device.
    ok(await call('votingSubmitPayment', { submissionId: second.submissionId, bankTransactionReference: 'FT555666777', phone: '08031234567' }, voter('new-device')));
  });

  test('status lookup needs the matching phone number and never leaks voter data', async () => {
    err(await call('votingLookupStatus', { reference: S.sub.paymentReference, phone: '08099999999' }, voter('x')), 'NOT_FOUND');
    err(await call('votingLookupStatus', { reference: 'VA-ZZZZ-ZZZZ', phone: '08031234567' }, voter('x')), 'NOT_FOUND');
    const r = ok(await call('votingLookupStatus', { reference: S.sub.paymentReference.toLowerCase(), phone: '+2348031234567' }, voter('x')));
    assert.equal(r.status, 'PENDING');
    assert.equal(r.amountMinor, 100000);
    assert.equal(r.contestantName, 'Ada Obi');
    assert.equal(r.bankAccount, null, 'bank details only while awaiting payment');
    const text = JSON.stringify(r);
    for (const secret of ['Tunde', 'tunde@example.com', '+234803', 'voter-1', 'lookupKeyHash', 'FT123456789']) {
      assert.equal(text.includes(secret), false, `lookup response must not contain ${secret}`);
    }
  });

  test('payment proof is refused after the reference expires, before the sweep runs', async () => {
    const r = ok(await call('votingCreateSubmission', body({ voteQuantity: 2 }), voter('voter-late')));
    await ctx.db.collection('voting_submissions').doc(r.submissionId).update({ paymentDueBy: new Date(Date.now() - 1000) });
    err(await call('votingSubmitPayment', { submissionId: r.submissionId, bankTransactionReference: 'FT700000001' }, voter('voter-late')), 'FAILED_PRECONDITION', /expired/);
    assert.equal((await ctx.db.collection('voting_submissions').doc(r.submissionId).get()).get('status'), 'AWAITING_PAYMENT');
    assert.equal((await ctx.db.collection('unique_keys').doc('bankRef:FT700000001').get()).exists, false, 'no lock is taken');
  });

  test('payment proof is refused once the competition is completed or archived', async () => {
    const r = ok(await call('votingCreateSubmission', body({ voteQuantity: 3 }), voter('voter-done')));
    const compRef = ctx.db.collection('competitions').doc(S.compId);
    for (const status of ['COMPLETED', 'ARCHIVED']) {
      await compRef.update({ status });
      err(await call('votingSubmitPayment', { submissionId: r.submissionId, bankTransactionReference: 'FT700000002' }, voter('voter-done')), 'FAILED_PRECONDITION', /closed/);
    }
    await compRef.update({ status: 'ACTIVE' });
    assert.equal((await ctx.db.collection('voting_submissions').doc(r.submissionId).get()).get('status'), 'AWAITING_PAYMENT');
  });

  test('voting is refused once the deadline passes, even if the stored status is stale', async () => {
    await ctx.db.collection('competitions').doc(S.comp2Id).update({ endDate: new Date(Date.now() - 1000) }); // still ACTIVE
    const kid = (await ctx.db.collection('contestants').where('competitionId', '==', S.comp2Id).limit(1).get()).docs[0].id;
    const res = await call('votingCreateSubmission', body({ competitionId: S.comp2Id, contestantId: kid }), voter());
    err(res, 'FAILED_PRECONDITION', /closed/);
  });

  test('closing voting stops new submissions; complete requires resolved payments', async () => {
    const r = ok(await call('competitionSetStatus', { competitionId: S.compId, action: 'close' }, SUPER));
    assert.equal(r.status, 'CLOSED');
    err(await call('votingCreateSubmission', body(), voter()), 'FAILED_PRECONDITION', /closed/);
    err(await call('competitionSetStatus', { competitionId: S.compId, action: 'complete' }, SUPER), 'FAILED_PRECONDITION', /pending/);
    err(await call('competitionSetStatus', { competitionId: S.compId, action: 'unpublish' }, SUPER), 'FAILED_PRECONDITION');
  });

  test('unpublished competitions are not votable', async () => {
    const now = Date.now();
    const c = ok(await call('competitionCreate', { title: 'Hidden Draft', startDate: iso(now - H), endDate: iso(now + H), pricePerVoteMinor: 100 }, SUPER));
    const k = ok(await call('contestantCreate', { competitionId: c.competitionId, fullName: 'Draft Person', contestantNumber: 1 }, SUPER));
    err(await call('votingCreateSubmission', body({ competitionId: c.competitionId, contestantId: k.contestantId }), voter()), 'NOT_FOUND');
  });

  test('lifecycle sweep closes competitions past their deadline', async () => {
    const { syncLifecycle } = require(path.join(fnDir, 'src/lib/competitionService.js'));
    const changed = await syncLifecycle({ db: ctx.db, FieldValue: ctx.FieldValue });
    assert.ok(changed >= 1);
    assert.equal((await ctx.db.collection('competitions').doc(S.comp2Id).get()).get('status'), 'CLOSED');
    const audit = await ctx.db.collection('audit_logs').where('action', '==', 'competition.auto_closed').get();
    assert.ok(audit.size >= 1);
  });
});
