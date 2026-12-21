'use strict';
const { test, before, after, describe } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
require('firebase/app').setLogLevel('silent');
const {
  doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc, collection, query, where, getDocs, serverTimestamp,
} = require('firebase/firestore');
const { PROJECT_ID, HOSTS } = require('../helpers');

const ALL = ['competitions.read', 'competitions.create', 'competitions.update', 'competitions.publish', 'competitions.close',
  'competitions.archive', 'contestants.read', 'contestants.manage', 'submissions.read', 'payments.verify', 'votes.adjust',
  'reports.competition', 'reports.financial', 'results.publish', 'bank_accounts.read', 'bank_accounts.manage',
  'admins.manage', 'settings.manage', 'audit.read'];
const VERIFIER = ['competitions.read', 'contestants.read', 'submissions.read', 'payments.verify'];
const MANAGER = ['competitions.read', 'competitions.update', 'contestants.read', 'contestants.manage', 'reports.competition'];

const admin = (role, permissions, extra = {}) => ({
  role, permissions, status: 'ACTIVE', competitionIds: [], allCompetitions: false, mfaRequired: false, email: `${role}@t.test`, ...extra,
});

let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...HOSTS.firestore, rules: fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8') },
  });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const put = (p, d) => setDoc(doc(db, p), d);
    await put('admins/super', admin('SUPER_ADMIN', ALL, { allCompetitions: true }));
    await put('admins/verifier', admin('VERIFICATION_ADMIN', VERIFIER, { competitionIds: ['c1'] }));
    await put('admins/manager', admin('COMPETITION_MANAGER', MANAGER, { competitionIds: ['c2'] }));
    await put('admins/suspended', admin('SUPER_ADMIN', ALL, { allCompetitions: true, status: 'SUSPENDED' }));
    await put('admins/mfasuper', admin('SUPER_ADMIN', ALL, { allCompetitions: true, mfaRequired: true }));

    await put('competitions/c1', { competitionId: 'c1', title: 'Public One', isPublic: true, status: 'ACTIVE' });
    await put('competitions/c2', { competitionId: 'c2', title: 'Draft Two', isPublic: false, status: 'DRAFT' });
    await put('contestants/k1', { competitionId: 'c1', fullName: 'A', approvedVoteTotal: 10 });
    await put('contestants/k2', { competitionId: 'c2', fullName: 'B', approvedVoteTotal: 0 });
    await put('public_contestants/k1', { competitionId: 'c1', fullName: 'A', isPublic: true, contestantNumber: 1 });
    await put('public_contestants/k2', { competitionId: 'c2', fullName: 'B', isPublic: false, contestantNumber: 1 });
    await put('voting_submissions/s1', { competitionId: 'c1', voter: { fullName: 'V', phone: '+2348030000000' }, status: 'PENDING', voterUid: 'voter1' });
    await put('voting_submissions/s2', { competitionId: 'c2', voter: { fullName: 'W', phone: '+2348030000001' }, status: 'PENDING' });
    await put('transactions/s1', { competitionId: 'c1', amountMinor: 100000, status: 'CONFIRMED' });
    await put('vote_records/approval_s1', { competitionId: 'c1', contestantId: 'k1', voteQuantity: 10, actionType: 'PAYMENT_APPROVAL' });
    await put('bank_accounts/b1', { bankName: 'Bank', accountNumber: '0123456789', status: 'ACTIVE' });
    await put('audit_logs/a1', { action: 'admin.create', actorUid: 'super' });
    await put('platform_settings/public', { platformName: 'VoteArena' });
    await put('platform_settings/global', { bankAccountMode: 'PLATFORM' });
    await put('notifications/n1', { recipientUid: 'verifier', title: 'New payment', readAt: null });
    await put('unique_keys/x', { ownerId: 'y' });
    await put('rate_limits/x', { count: 1 });
  });
});

after(async () => { await env.cleanup(); });

const anon = () => env.unauthenticatedContext().firestore();
const as = (uid, token) => env.authenticatedContext(uid, token).firestore();
const voter = () => env.authenticatedContext('voter1', { firebase: { sign_in_provider: 'anonymous' } }).firestore();

describe('public visitors', () => {
  test('can read published competitions and public contestants', async () => {
    await assertSucceeds(getDoc(doc(anon(), 'competitions/c1')));
    await assertSucceeds(getDocs(query(collection(anon(), 'competitions'), where('isPublic', '==', true))));
    await assertSucceeds(getDoc(doc(anon(), 'public_contestants/k1')));
    await assertSucceeds(getDocs(query(collection(anon(), 'public_contestants'), where('competitionId', '==', 'c1'), where('isPublic', '==', true))));
    await assertSucceeds(getDoc(doc(anon(), 'platform_settings/public')));
  });

  test('cannot read unpublished competitions or list without the public filter', async () => {
    await assertFails(getDoc(doc(anon(), 'competitions/c2')));
    await assertFails(getDocs(collection(anon(), 'competitions')));
    await assertFails(getDoc(doc(anon(), 'public_contestants/k2')));
  });

  test('cannot read private voter, financial, ledger or admin data', async () => {
    for (const p of ['contestants/k1', 'voting_submissions/s1', 'transactions/s1', 'vote_records/approval_s1',
      'bank_accounts/b1', 'admins/super', 'audit_logs/a1', 'platform_settings/global', 'notifications/n1',
      'unique_keys/x', 'rate_limits/x']) {
      await assertFails(getDoc(doc(anon(), p)));
      await assertFails(getDoc(doc(voter(), p)));
    }
    await assertFails(getDocs(collection(anon(), 'voting_submissions')));
  });

  test('cannot write anything: no submissions, vote totals, ledger entries or approvals', async () => {
    for (const db of [anon(), voter()]) {
      await assertFails(addDoc(collection(db, 'voting_submissions'), { competitionId: 'c1', amountMinor: 1, status: 'PENDING' }));
      await assertFails(updateDoc(doc(db, 'contestants/k1'), { approvedVoteTotal: 999999 }));
      await assertFails(updateDoc(doc(db, 'public_contestants/k1'), { voteTotal: 999999 }));
      await assertFails(setDoc(doc(db, 'vote_records/fake'), { competitionId: 'c1', voteQuantity: 1000 }));
      await assertFails(updateDoc(doc(db, 'voting_submissions/s1'), { status: 'APPROVED' }));
      await assertFails(setDoc(doc(db, 'admins/voter1'), admin('SUPER_ADMIN', ALL, { allCompetitions: true })));
      await assertFails(updateDoc(doc(db, 'competitions/c1'), { pricePerVoteMinor: 1 }));
      await assertFails(setDoc(doc(db, 'platform_settings/public'), { platformName: 'Hacked' }));
    }
  });
});

describe('administrators', () => {
  test('super admin can read every business collection', async () => {
    const db = as('super');
    for (const p of ['competitions/c2', 'contestants/k2', 'voting_submissions/s2', 'transactions/s1', 'vote_records/approval_s1',
      'bank_accounts/b1', 'admins/verifier', 'audit_logs/a1', 'platform_settings/global']) {
      await assertSucceeds(getDoc(doc(db, p)));
    }
    await assertSucceeds(getDocs(collection(db, 'voting_submissions')));
    await assertSucceeds(getDocs(collection(db, 'admins')));
  });

  test('even a super admin cannot write directly — all writes go through Cloud Functions', async () => {
    const db = as('super');
    await assertFails(updateDoc(doc(db, 'contestants/k1'), { approvedVoteTotal: 11 }));
    await assertFails(updateDoc(doc(db, 'voting_submissions/s1'), { status: 'APPROVED' }));
    await assertFails(setDoc(doc(db, 'vote_records/x'), { competitionId: 'c1', voteQuantity: 5 }));
    await assertFails(deleteDoc(doc(db, 'vote_records/approval_s1')));
    await assertFails(updateDoc(doc(db, 'admins/verifier'), { role: 'SUPER_ADMIN' }));
    await assertFails(deleteDoc(doc(db, 'audit_logs/a1')));
    await assertFails(updateDoc(doc(db, 'bank_accounts/b1'), { accountNumber: '9999999999' }));
  });

  test('verification admin sees submissions only for assigned competitions', async () => {
    const db = as('verifier');
    await assertSucceeds(getDoc(doc(db, 'voting_submissions/s1')));
    await assertFails(getDoc(doc(db, 'voting_submissions/s2')));
    await assertSucceeds(getDocs(query(collection(db, 'voting_submissions'), where('competitionId', '==', 'c1'))));
    await assertSucceeds(getDocs(query(collection(db, 'voting_submissions'), where('competitionId', 'in', ['c1']))));
    await assertFails(getDocs(collection(db, 'voting_submissions')));
    await assertFails(getDocs(query(collection(db, 'voting_submissions'), where('competitionId', 'in', ['c1', 'c2']))));
    await assertSucceeds(getDoc(doc(db, 'transactions/s1')));
    await assertSucceeds(getDoc(doc(db, 'contestants/k1')));
    await assertFails(getDoc(doc(db, 'contestants/k2')));
  });

  test('verification admin cannot read platform-level data', async () => {
    const db = as('verifier');
    await assertFails(getDoc(doc(db, 'bank_accounts/b1')));
    await assertFails(getDoc(doc(db, 'audit_logs/a1')));
    await assertFails(getDoc(doc(db, 'admins/super')));
    await assertFails(getDocs(collection(db, 'admins')));
    await assertFails(getDoc(doc(db, 'platform_settings/global')));
    await assertSucceeds(getDoc(doc(db, 'admins/verifier'))); // own profile
  });

  test('competition manager manages contestants in scope but cannot see payments', async () => {
    const db = as('manager');
    await assertSucceeds(getDoc(doc(db, 'competitions/c2')));
    await assertSucceeds(getDoc(doc(db, 'contestants/k2')));
    await assertFails(getDoc(doc(db, 'contestants/k1')));
    await assertFails(getDoc(doc(db, 'voting_submissions/s2')));
    await assertFails(getDoc(doc(db, 'transactions/s1')));
    await assertSucceeds(getDocs(query(collection(db, 'contestants'), where('competitionId', '==', 'c2'))));
  });

  test('suspended administrators lose all admin access', async () => {
    const db = as('suspended');
    await assertFails(getDoc(doc(db, 'voting_submissions/s1')));
    await assertFails(getDoc(doc(db, 'competitions/c2')));
    await assertSucceeds(getDoc(doc(db, 'admins/suspended'))); // can still see why
  });

  test('MFA-required administrators need a second-factor sign-in', async () => {
    await assertFails(getDoc(doc(as('mfasuper'), 'voting_submissions/s1')));
    const withMfa = as('mfasuper', { firebase: { sign_in_provider: 'password', sign_in_second_factor: 'totp' } });
    await assertSucceeds(getDoc(doc(withMfa, 'voting_submissions/s1')));
  });

  test('a signed-in non-admin is treated as public', async () => {
    const db = as('random-user');
    await assertFails(getDoc(doc(db, 'competitions/c2')));
    await assertFails(getDoc(doc(db, 'voting_submissions/s1')));
    await assertFails(getDoc(doc(db, 'admins/super')));
  });
});

describe('notifications', () => {
  test('recipient can read and only mark as read', async () => {
    const db = as('verifier');
    await assertSucceeds(getDoc(doc(db, 'notifications/n1')));
    await assertSucceeds(getDocs(query(collection(db, 'notifications'), where('recipientUid', '==', 'verifier'))));
    await assertFails(updateDoc(doc(db, 'notifications/n1'), { title: 'changed' }));
    await assertFails(updateDoc(doc(db, 'notifications/n1'), { readAt: new Date(0) }));
    await assertSucceeds(updateDoc(doc(db, 'notifications/n1'), { readAt: serverTimestamp() }));
    await assertFails(deleteDoc(doc(db, 'notifications/n1')));
  });

  test('other administrators cannot read someone else\'s notifications', async () => {
    await assertFails(getDoc(doc(as('manager'), 'notifications/n1')));
    await assertFails(getDocs(collection(as('manager'), 'notifications')));
  });
});
