'use strict';
/**
 * Integration tests for Phase 4 — payment verification engine, vote ledger, aggregates, reversals,
 * adjustments, reconciliation and expiry — against the Auth, Firestore and Functions emulators.
 *
 * Includes concurrency tests (many simultaneous callable requests racing on the same documents) and
 * idempotency tests (retries and double clicks must never credit votes twice).
 */
const { test, before, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { PROJECT_ID, clearFirestore, clearAuth, emulatorToken, call } = require('../helpers');

process.env.GCLOUD_PROJECT = PROJECT_ID;
const fnDir = path.join(__dirname, '../../functions');
const { bootstrap } = require(path.join(fnDir, 'scripts/bootstrap-super-admin.js'));
const { context } = require(path.join(fnDir, 'scripts/_admin-context.js'));
const paymentService = require(path.join(fnDir, 'src/lib/paymentService.js'));

const H = 3600_000;
const iso = (ms) => new Date(ms).toISOString();
let ctx;
let SUPER;
let VER; // verification admin for comp A (with second factor)
let VER2; // second verification admin for comp A
let VER_B; // verification admin for comp B only
let MGR; // competition manager for comp A (no payments.verify)
const S = {};

const ok = (res) => { assert.ok(res.result, `expected success, got ${JSON.stringify(res.error || res).slice(0, 400)}`); return res.result; };
const err = (res, status, re) => {
  assert.ok(res.error, `expected ${status}, got ${JSON.stringify(res).slice(0, 300)}`);
  assert.equal(res.error.status, status, res.error.message);
  if (re) assert.match(res.error.message, re);
  return res.error;
};
const PHONE = '0803 123 4567';
let voterSeq = 0;
const voter = () => emulatorToken(`p4-voter-${++voterSeq}`, { provider: 'anonymous' });

const doc = async (p) => (await ctx.db.doc(p).get());
const data = async (p) => (await doc(p)).data();
const total = async (kid) => (await data(`contestants/${kid}`)).approvedVoteTotal;
const ledgerFor = async (field, value) => (await ctx.db.collection('vote_records').where(field, '==', value).get()).docs.map((d) => d.data());
const audits = async (action, targetId) => (await ctx.db.collection('audit_logs').where('action', '==', action).where('targetId', '==', targetId).get()).docs.map((d) => d.data());

/** Rate limits are per minute/10 minutes; these tests issue more calls than a human would, so reset them between groups. */
async function resetRateLimits() {
  const snap = await ctx.db.collection('rate_limits').get();
  await Promise.all(snap.docs.map((d) => d.ref.delete()));
}

let refSeq = 0;
const nextRef = () => `P4TX${Date.now().toString(36).toUpperCase()}${++refSeq}`;

/** A real submission through the public callables: create → submit payment proof. Returns { submissionId, paymentReference, amountMinor }. */
async function pending({ competitionId = S.compA, contestantId = S.k1, qty = 10, bankRef = nextRef() } = {}) {
  const token = voter();
  const created = ok(await call('votingCreateSubmission', {
    competitionId, contestantId, voteQuantity: qty, consent: true, voter: { fullName: 'Tunde Bello', phone: PHONE },
  }, token));
  ok(await call('votingSubmitPayment', { submissionId: created.submissionId, bankTransactionReference: bankRef, payerName: 'Tunde Bello' }, token));
  return { ...created, bankRef };
}

const approve = (sub, token = VER, extra = {}) => call('paymentApprove', { submissionId: sub.submissionId, expectedAmountMinor: sub.amountMinor, ...extra }, token);

before(async () => {
  await clearFirestore();
  await clearAuth();
  ctx = context(PROJECT_ID);
  const r = await bootstrap(['--project', PROJECT_ID, '--email', 'owner@votearena.test', '--name', 'Owner'], { ...process.env, BOOTSTRAP_ADMIN_PASSWORD: 'Owner-Password-123' });
  SUPER = emulatorToken(r.admin.uid, { email: 'owner@votearena.test', secondFactor: 'totp' });

  const bank = ok(await call('bankAccountCreate', { bankName: 'GTBank', accountName: 'VoteArena Ltd', accountNumber: '0123456789' }, SUPER));
  ok(await call('settingsUpdate', { global: { platformBankAccountId: bank.bankAccountId } }, SUPER));
  const now = Date.now();
  const comp = (title, o = {}) => call('competitionCreate', {
    title, startDate: iso(now - H), endDate: iso(now + 48 * H), pricePerVoteMinor: 10000, minVoteQuantity: 1, maxVoteQuantity: 1000,
    resultVisibility: 'LIVE_LEADERBOARD', ...o,
  }, SUPER);
  S.compA = ok(await comp('Payments Pageant')).competitionId;
  S.compB = ok(await comp('Other Contest', { pricePerVoteMinor: 5000, resultVisibility: 'COUNTS_ONLY' })).competitionId;
  const kont = async (cid, n, name) => ok(await call('contestantCreate', { competitionId: cid, fullName: name, contestantNumber: n }, SUPER)).contestantId;
  S.k1 = await kont(S.compA, 1, 'Ada Obi');
  S.k2 = await kont(S.compA, 2, 'Bisi Lawal');
  S.k3 = await kont(S.compA, 3, 'Chika Eze');
  S.kb = await kont(S.compB, 1, 'Dayo Ola');
  ok(await call('competitionSetStatus', { competitionId: S.compA, action: 'publish' }, SUPER));
  ok(await call('competitionSetStatus', { competitionId: S.compB, action: 'publish' }, SUPER));

  const admin = async (email, role, competitionIds) => ok(await call('adminCreate', { email, displayName: email.split('@')[0], role, competitionIds }, SUPER)).admin.uid;
  S.verUid = await admin('ver@votearena.test', 'VERIFICATION_ADMIN', [S.compA]);
  VER = emulatorToken(S.verUid, { email: 'ver@votearena.test', secondFactor: 'totp' });
  VER2 = emulatorToken(await admin('ver2@votearena.test', 'VERIFICATION_ADMIN', [S.compA]), { email: 'ver2@votearena.test', secondFactor: 'totp' });
  VER_B = emulatorToken(await admin('verb@votearena.test', 'VERIFICATION_ADMIN', [S.compB]), { email: 'verb@votearena.test', secondFactor: 'totp' });
  MGR = emulatorToken(await admin('mgr@votearena.test', 'COMPETITION_MANAGER', [S.compA]), { email: 'mgr@votearena.test' });
});

describe('access control', () => {
  test('only in-scope verification admins with MFA can approve, reject or flag', async () => {
    await resetRateLimits();
    const sub = await pending();
    S.scopeSub = sub;
    err(await approve(sub, MGR), 'PERMISSION_DENIED');
    err(await approve(sub, VER_B), 'PERMISSION_DENIED');
    err(await approve(sub, voter()), 'PERMISSION_DENIED');
    err(await call('paymentApprove', { submissionId: sub.submissionId, expectedAmountMinor: sub.amountMinor }), 'UNAUTHENTICATED');
    const noMfa = emulatorToken(S.verUid, { email: 'ver@votearena.test' });
    const e = err(await approve(sub, noMfa), 'FAILED_PRECONDITION', /Multi-factor/);
    assert.equal(e.details.reason, 'mfa-required');
    err(await call('paymentReject', { submissionId: sub.submissionId, reason: 'No such transfer' }, VER_B), 'PERMISSION_DENIED');
    err(await call('paymentFlag', { submissionId: sub.submissionId, reason: 'Check statement' }, MGR), 'PERMISSION_DENIED');
    assert.equal((await data(`voting_submissions/${sub.submissionId}`)).status, 'PENDING', 'denied calls change nothing');
    assert.equal(await total(S.k1), 0);
  });

  test('verification admins cannot reverse, adjust or reconcile (super admin only by default)', async () => {
    err(await call('paymentReverse', { submissionId: S.scopeSub.submissionId, reason: 'Bank recalled the transfer', confirmation: 'x' }, VER), 'PERMISSION_DENIED');
    err(await call('voteAdjust', { contestantId: S.k1, delta: 5, reason: 'Offline payment correction', requestId: 'req-deny-1', confirmation: 'ADJUST' }, VER), 'PERMISSION_DENIED');
    err(await call('voteReconcile', { competitionId: S.compA }, VER), 'PERMISSION_DENIED');
  });
});

describe('approval', () => {
  test('validates input and never trusts a stale or browser-altered amount', async () => {
    const sub = S.scopeSub;
    err(await call('paymentApprove', { submissionId: sub.submissionId }, VER), 'INVALID_ARGUMENT');
    err(await call('paymentApprove', { submissionId: sub.submissionId, expectedAmountMinor: '100000' }, VER), 'INVALID_ARGUMENT');
    const e = err(await approve(sub, VER, { expectedAmountMinor: sub.amountMinor - 1 }), 'FAILED_PRECONDITION', /does not match/);
    assert.equal(e.details.reason, 'amount-mismatch');
    err(await call('paymentApprove', { submissionId: 'doesNotExist', expectedAmountMinor: 1000 }, VER), 'NOT_FOUND');

    const unpaid = ok(await call('votingCreateSubmission', { competitionId: S.compA, contestantId: S.k1, voteQuantity: 3, consent: true, voter: { fullName: 'Ngozi Ade', phone: PHONE } }, voter()));
    S.unpaid = unpaid;
    err(await approve(unpaid), 'FAILED_PRECONDITION', /pending or flagged/);
    assert.equal(await total(S.k1), 0);
  });

  test('approval atomically writes ledger, aggregates, transaction, lock, submission and audit', async () => {
    const sub = S.scopeSub; // 10 votes × ₦100
    const r = ok(await approve(sub, VER, { note: 'Matched on statement line 14' }));
    assert.deepEqual(r, { submissionId: sub.submissionId, status: 'APPROVED', alreadyApproved: false, votesCredited: 10, contestantTotal: 10 });

    const s = await data(`voting_submissions/${sub.submissionId}`);
    assert.equal(s.status, 'APPROVED');
    assert.equal(s.reviewedBy, S.verUid);
    assert.ok(s.reviewedAt);
    assert.equal(s.voteRecordId, `approval_${sub.submissionId}`);

    const entry = await data(`vote_records/approval_${sub.submissionId}`);
    assert.equal(entry.actionType, 'PAYMENT_APPROVAL');
    assert.equal(entry.votes, 10);
    assert.equal(entry.amountMinor, 100000);
    assert.equal(entry.contestantId, S.k1);
    assert.equal(entry.competitionId, S.compA);
    assert.equal(entry.contestantTotalBefore, 0);
    assert.equal(entry.contestantTotalAfter, 10);
    assert.equal(entry.actorUid, S.verUid);
    assert.equal(entry.reason, 'Matched on statement line 14');
    assert.ok(entry.createdAt);

    const t = await data(`transactions/${sub.submissionId}`);
    assert.equal(t.status, 'CONFIRMED');
    assert.equal(t.amountMinor, 100000);
    assert.equal(t.voteQuantity, 10);
    assert.equal(t.verifiedBy, S.verUid);
    assert.equal(t.bankTransactionRefNormalized, s.bankTransactionRefNormalized);

    const lock = await data(`unique_keys/approvedBankRef:${s.bankTransactionRefNormalized}`);
    assert.equal(lock.ownerId, sub.submissionId);

    assert.equal(await total(S.k1), 10);
    const stats = await data(`competition_stats/${S.compA}`);
    assert.equal(stats.totalVotes, 10);
    assert.equal(stats.paymentVotes, 10);
    assert.equal(stats.approvedAmountMinor, 100000);
    assert.equal(stats.approvedSubmissions, 1);

    const log = await audits('payment.approve', sub.submissionId);
    assert.equal(log.length, 1);
    assert.equal(log[0].actorUid, S.verUid);
    assert.equal(log[0].competitionId, S.compA);

    const pub = await data(`public_contestants/${S.k1}`);
    assert.equal(pub.voteTotal, 10);
    assert.equal(pub.rank, 1);
    assert.equal((await data(`public_contestants/${S.k2}`)).rank, 2, 'leaderboard re-ranked after approval');

    const status = ok(await call('votingLookupStatus', { reference: sub.paymentReference, phone: PHONE }, voter()));
    assert.equal(status.status, 'APPROVED');
    assert.ok(status.reviewedAt);
    assert.equal('reviewedBy' in status, false, 'reviewer identity is never public');
  });

  test('idempotent: repeating an approval credits nothing and writes nothing', async () => {
    const sub = S.scopeSub;
    const before = (await ctx.db.collection('audit_logs').get()).size;
    const r = ok(await approve(sub, VER2));
    assert.equal(r.alreadyApproved, true);
    assert.equal(r.votesCredited, 0);
    assert.equal(r.contestantTotal, 10);
    assert.equal(await total(S.k1), 10);
    assert.equal((await ledgerFor('submissionId', sub.submissionId)).length, 1);
    assert.equal((await data(`competition_stats/${S.compA}`)).totalVotes, 10);
    assert.equal((await ctx.db.collection('audit_logs').get()).size, before, 'no audit noise for no-op retries');
  });
});

describe('rejection and flagging', () => {
  test('reject requires a reason, is idempotent, and blocks approval', async () => {
    await resetRateLimits();
    const sub = await pending({ contestantId: S.k2, qty: 4 });
    err(await call('paymentReject', { submissionId: sub.submissionId, reason: 'no' }, VER), 'INVALID_ARGUMENT');
    const r = ok(await call('paymentReject', { submissionId: sub.submissionId, reason: 'Transfer not found on statement' }, VER));
    assert.equal(r.status, 'REJECTED');
    assert.equal(r.alreadyRejected, false);
    assert.equal(ok(await call('paymentReject', { submissionId: sub.submissionId, reason: 'Transfer not found on statement' }, VER2)).alreadyRejected, true);
    err(await approve(sub), 'FAILED_PRECONDITION', /pending or flagged/);
    assert.equal(await total(S.k2), 0);
    assert.equal((await ledgerFor('submissionId', sub.submissionId)).length, 0);
    assert.equal((await data(`competition_stats/${S.compA}`)).rejectedSubmissions, 1);
    assert.equal((await audits('payment.reject', sub.submissionId)).length, 1);

    const status = ok(await call('votingLookupStatus', { reference: sub.paymentReference, phone: PHONE }, voter()));
    assert.equal(status.status, 'REJECTED');
    assert.equal(status.rejectionReason, 'Transfer not found on statement');

    // A rejected claim does not burn the bank reference: the genuine payer can still use it.
    const retry = await pending({ contestantId: S.k2, qty: 4, bankRef: sub.bankRef });
    ok(await approve(retry));
    assert.equal(await total(S.k2), 4);
  });

  test('flag and unflag move between PENDING and FLAGGED without touching votes; flagged can be approved', async () => {
    const sub = await pending({ contestantId: S.k3, qty: 2 });
    err(await call('paymentFlag', { submissionId: sub.submissionId, reason: '?' }, VER), 'INVALID_ARGUMENT');
    assert.equal(ok(await call('paymentFlag', { submissionId: sub.submissionId, reason: 'Amount on receipt differs' }, VER)).status, 'FLAGGED');
    assert.equal(ok(await call('paymentFlag', { submissionId: sub.submissionId, reason: 'Amount on receipt differs' }, VER)).unchanged, true);
    const s = await data(`voting_submissions/${sub.submissionId}`);
    assert.equal(s.flagReason, 'Amount on receipt differs');
    const pub = ok(await call('votingLookupStatus', { reference: sub.paymentReference, phone: PHONE }, voter()));
    assert.equal(pub.status, 'PENDING', 'internal review flags are not exposed to voters');
    assert.equal(ok(await call('paymentFlag', { submissionId: sub.submissionId, flagged: false, reason: 'Bank confirmed amount' }, VER)).status, 'PENDING');
    ok(await call('paymentFlag', { submissionId: sub.submissionId, reason: 'Second look' }, VER));
    ok(await approve(sub));
    assert.equal(await total(S.k3), 2);
    err(await call('paymentFlag', { submissionId: sub.submissionId, reason: 'Too late now' }, VER), 'FAILED_PRECONDITION');
    assert.equal((await audits('payment.flag', sub.submissionId)).length, 2);
    assert.equal((await audits('payment.unflag', sub.submissionId)).length, 1);
  });
});

describe('reversal', () => {
  test('reversal writes a negative ledger entry, never edits the original, and is idempotent', async () => {
    await resetRateLimits();
    const sub = await pending({ contestantId: S.k2, qty: 6 });
    ok(await approve(sub));
    const before = await total(S.k2);
    const statsBefore = await data(`competition_stats/${S.compA}`);
    const phrase = `REVERSE ${sub.paymentReference}`;
    err(await call('paymentReverse', { submissionId: sub.submissionId, reason: 'Bank recalled the transfer', confirmation: 'REVERSE' }, SUPER), 'INVALID_ARGUMENT');
    err(await call('paymentReverse', { submissionId: sub.submissionId, reason: 'short', confirmation: phrase }, SUPER), 'INVALID_ARGUMENT');
    err(await call('paymentReverse', { submissionId: S.unpaid.submissionId, reason: 'Bank recalled the transfer', confirmation: `REVERSE ${S.unpaid.paymentReference}` }, SUPER), 'FAILED_PRECONDITION');

    const r = ok(await call('paymentReverse', { submissionId: sub.submissionId, reason: 'Bank recalled the transfer', confirmation: phrase.toLowerCase() }, SUPER));
    assert.equal(r.status, 'REVERSED');
    assert.equal(r.votesRemoved, 6);
    assert.equal(r.contestantTotal, before - 6);
    assert.equal(await total(S.k2), before - 6);

    const original = await data(`vote_records/approval_${sub.submissionId}`);
    assert.equal(original.votes, 6, 'original approval entry is untouched');
    const rev = await data(`vote_records/reversal_${sub.submissionId}`);
    assert.equal(rev.actionType, 'REVERSAL');
    assert.equal(rev.votes, -6);
    assert.equal(rev.amountMinor, -60000);
    assert.equal(rev.reason, 'Bank recalled the transfer');

    assert.equal((await data(`transactions/${sub.submissionId}`)).status, 'REVERSED');
    const s = await data(`voting_submissions/${sub.submissionId}`);
    assert.equal(s.status, 'REVERSED');
    assert.equal(s.reversalReason, 'Bank recalled the transfer');
    const stats = await data(`competition_stats/${S.compA}`);
    assert.equal(stats.totalVotes, statsBefore.totalVotes - 6);
    assert.equal(stats.approvedAmountMinor, statsBefore.approvedAmountMinor - 60000);
    assert.equal(stats.reversedVotes, 6);
    assert.equal((await audits('payment.reverse', sub.submissionId)).length, 1);

    const again = ok(await call('paymentReverse', { submissionId: sub.submissionId, reason: 'Bank recalled the transfer', confirmation: phrase }, SUPER));
    assert.equal(again.alreadyReversed, true);
    assert.equal(await total(S.k2), before - 6);
    assert.equal((await ledgerFor('submissionId', sub.submissionId)).length, 2);

    err(await approve(sub), 'FAILED_PRECONDITION', /pending or flagged/);
    assert.equal(ok(await call('votingLookupStatus', { reference: sub.paymentReference, phone: PHONE }, voter())).status, 'REVERSED');
    S.reversed = sub;
  });

  test('a reversed bank transfer can never back another vote', async () => {
    const token = voter();
    const created = ok(await call('votingCreateSubmission', { competitionId: S.compA, contestantId: S.k1, voteQuantity: 6, consent: true, voter: { fullName: 'Tunde Bello', phone: PHONE } }, token));
    err(await call('votingSubmitPayment', { submissionId: created.submissionId, bankTransactionReference: S.reversed.bankRef }, token), 'ALREADY_EXISTS', /only be used once/);
  });
});

describe('manual adjustments', () => {
  test('validated, confirmed, never below zero, and idempotent per request ID', async () => {
    await resetRateLimits();
    const base = { contestantId: S.k3, reason: 'Offline payment approved by board', confirmation: 'ADJUST' };
    err(await call('voteAdjust', { ...base, delta: 0, requestId: 'req-zero' }, SUPER), 'INVALID_ARGUMENT', /zero/);
    err(await call('voteAdjust', { ...base, delta: 1.5, requestId: 'req-frac' }, SUPER), 'INVALID_ARGUMENT');
    err(await call('voteAdjust', { ...base, delta: 5, requestId: 'req-nc', confirmation: 'yes' }, SUPER), 'INVALID_ARGUMENT');
    err(await call('voteAdjust', { ...base, delta: 5, requestId: 'bad id/with slash' }, SUPER), 'INVALID_ARGUMENT');
    const t0 = await total(S.k3);
    const e = err(await call('voteAdjust', { ...base, delta: -(t0 + 1), requestId: 'req-neg' }, SUPER), 'FAILED_PRECONDITION', /below zero/);
    assert.equal(e.details.reason, 'negative-total');

    const r = ok(await call('voteAdjust', { ...base, delta: 25, requestId: 'req-plus-25' }, SUPER));
    assert.equal(r.contestantTotal, t0 + 25);
    assert.equal(r.alreadyApplied, false);
    const again = ok(await call('voteAdjust', { ...base, delta: 25, requestId: 'req-plus-25' }, SUPER));
    assert.equal(again.alreadyApplied, true);
    assert.equal(await total(S.k3), t0 + 25);
    err(await call('voteAdjust', { ...base, delta: 30, requestId: 'req-plus-25' }, SUPER), 'ALREADY_EXISTS', /different adjustment/);

    ok(await call('voteAdjust', { ...base, delta: -5, reason: 'Duplicate offline credit removed', requestId: 'req-minus-5' }, SUPER));
    assert.equal(await total(S.k3), t0 + 20);
    const entry = await data('vote_records/adjust_req-minus-5');
    assert.equal(entry.actionType, 'ADJUSTMENT');
    assert.equal(entry.votes, -5);
    assert.equal(entry.submissionId, null);
    assert.equal((await data(`competition_stats/${S.compA}`)).adjustmentVotes, 20);
    assert.equal((await audits('votes.adjust', S.k3)).length, 2);
  });
});

describe('concurrency', () => {
  test('10 simultaneous approvals of one submission credit its votes exactly once', async () => {
    await resetRateLimits();
    const sub = await pending({ contestantId: S.k1, qty: 7 });
    const before = await total(S.k1);
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => approve(sub, i % 2 ? VER : VER2)));
    const fresh = results.filter((x) => x.result && x.result.alreadyApproved === false);
    const repeats = results.filter((x) => x.result && x.result.alreadyApproved === true);
    const errors = results.filter((x) => x.error);
    assert.equal(fresh.length, 1, `exactly one request credits votes: ${JSON.stringify(results.map((x) => x.result || x.error.status))}`);
    // Every other request either saw the approval (idempotent no-op) or lost the transaction race outright.
    assert.equal(repeats.length + errors.length, 9);
    errors.forEach((x) => assert.ok(['ABORTED', 'FAILED_PRECONDITION', 'RESOURCE_EXHAUSTED'].includes(x.error.status), x.error.status));
    assert.equal(await total(S.k1), before + 7);
    assert.equal((await ledgerFor('submissionId', sub.submissionId)).length, 1);
    assert.equal((await audits('payment.approve', sub.submissionId)).length, 1);
  });

  test('simultaneous approvals of different submissions for one contestant all add up', async () => {
    await resetRateLimits();
    const qtys = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    const subs = [];
    for (const qty of qtys) subs.push(await pending({ contestantId: S.k2, qty }));
    const before = await total(S.k2);
    const statsBefore = await data(`competition_stats/${S.compA}`);
    await resetRateLimits();
    const results = await Promise.all(subs.map((s, i) => approve(s, i % 2 ? VER : VER2)));
    results.forEach((x) => ok(x));
    const sum = qtys.reduce((a, b) => a + b, 0);
    assert.equal(await total(S.k2), before + sum);
    const stats = await data(`competition_stats/${S.compA}`);
    assert.equal(stats.totalVotes, statsBefore.totalVotes + sum);
    assert.equal(stats.approvedSubmissions, statsBefore.approvedSubmissions + qtys.length);
    assert.equal(stats.approvedAmountMinor, statsBefore.approvedAmountMinor + sum * 10000);
    // Each ledger entry records a distinct running total: the increments were serialised, none lost.
    const afters = (await Promise.all(subs.map((s) => data(`vote_records/approval_${s.submissionId}`)))).map((e) => e.contestantTotalAfter).sort((a, b) => a - b);
    assert.equal(new Set(afters).size, qtys.length);
    assert.equal(afters[afters.length - 1], before + sum);
  });

  test('two submissions sharing one bank reference: at most one is ever approved', async () => {
    await resetRateLimits();
    const a = await pending({ contestantId: S.k1, qty: 3 });
    const sa = await data(`voting_submissions/${a.submissionId}`);
    // Plant a second PENDING claim on the same transfer, as if it had slipped past the submit-time lock
    // (e.g. legacy data or a manual import). Only the approval path stands between it and double credit.
    const bId = `planted${Date.now()}`;
    await ctx.db.doc(`voting_submissions/${bId}`).set({ ...sa, paymentReference: 'VA-PLNT-0001', lookupKeyHash: 'x', contestantId: S.k2, contestantName: 'Bisi Lawal', contestantNumber: 2 });
    const before = { k1: await total(S.k1), k2: await total(S.k2) };
    const [ra, rb] = await Promise.all([approve(a, VER), approve({ submissionId: bId, amountMinor: sa.amountMinor }, VER2)]);
    assert.ok(ra.result, 'the lock owner is approved');
    const e = err(rb, 'FAILED_PRECONDITION', /attached to another submission/);
    assert.equal(e.details.reason, 'bank-reference-conflict');
    assert.equal(await total(S.k1), before.k1 + 3);
    assert.equal(await total(S.k2), before.k2);

    // Defence in depth: even if the submit-time lock were re-pointed at the planted claim, the permanent
    // approved-reference lock still refuses a second credit for the same transfer.
    await ctx.db.doc(`unique_keys/bankRef:${sa.bankTransactionRefNormalized}`).update({ ownerId: bId });
    const e2 = err(await approve({ submissionId: bId, amountMinor: sa.amountMinor }, VER), 'ALREADY_EXISTS', /already been used/);
    assert.equal(e2.details.reason, 'duplicate-bank-reference');
    assert.equal((await data(`voting_submissions/${bId}`)).status, 'PENDING');
    assert.equal(await total(S.k2), before.k2);
    await ctx.db.doc(`unique_keys/bankRef:${sa.bankTransactionRefNormalized}`).update({ ownerId: a.submissionId });
    ok(await call('paymentReject', { submissionId: bId, reason: 'Duplicate claim on a used transfer' }, VER));
  });

  test('simultaneous approve and reject: exactly one decision wins and state stays consistent', async () => {
    await resetRateLimits();
    for (let i = 0; i < 4; i += 1) {
      const sub = await pending({ contestantId: S.k3, qty: 2 });
      const before = await total(S.k3);
      const [ra, rr] = await Promise.all([
        approve(sub, VER),
        call('paymentReject', { submissionId: sub.submissionId, reason: 'Racing rejection test' }, VER2),
      ]);
      const s = await data(`voting_submissions/${sub.submissionId}`);
      const ledger = await ledgerFor('submissionId', sub.submissionId);
      assert.ok(['APPROVED', 'REJECTED'].includes(s.status));
      assert.notEqual(Boolean(ra.result), Boolean(rr.result), 'exactly one call succeeds');
      if (s.status === 'APPROVED') {
        assert.ok(ra.result);
        assert.equal(ledger.length, 1);
        assert.equal(await total(S.k3), before + 2);
      } else {
        assert.ok(rr.result);
        assert.equal(ledger.length, 0);
        assert.equal(await total(S.k3), before);
      }
    }
  });

  test('simultaneous reversals and same-ID adjustments apply once', async () => {
    await resetRateLimits();
    const sub = await pending({ contestantId: S.k1, qty: 9 });
    ok(await approve(sub));
    const before = await total(S.k1);
    const reverse = () => call('paymentReverse', { submissionId: sub.submissionId, reason: 'Chargeback from issuing bank', confirmation: `REVERSE ${sub.paymentReference}` }, SUPER);
    const rev = await Promise.all(Array.from({ length: 5 }, reverse));
    assert.equal(rev.filter((x) => x.result && !x.result.alreadyReversed).length, 1);
    assert.equal(await total(S.k1), before - 9);
    assert.equal((await ledgerFor('submissionId', sub.submissionId)).length, 2);

    const adjust = () => call('voteAdjust', { contestantId: S.k1, delta: 11, reason: 'Concurrent retry of one correction', requestId: 'req-race-11', confirmation: 'ADJUST' }, SUPER);
    const adj = await Promise.all(Array.from({ length: 5 }, adjust));
    assert.equal(adj.filter((x) => x.result && !x.result.alreadyApplied).length, 1);
    adj.filter((x) => x.error).forEach((x) => assert.equal(x.error.status, 'ABORTED'));
    assert.equal(await total(S.k1), before - 9 + 11);
    assert.equal((await ledgerFor('voteRecordId', 'adjust_req-race-11')).length, 1);
  });
});

describe('reconciliation', () => {
  test('ledger sums equal stored totals and stats after all of the above', async () => {
    await resetRateLimits();
    const r = ok(await call('voteReconcile', { competitionId: S.compA }, SUPER));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.mismatches, 0);
    assert.equal(r.statsOk, true);
    const stored = (await Promise.all([S.k1, S.k2, S.k3].map(total))).reduce((a, b) => a + b, 0);
    assert.equal(r.ledgerTotal, stored);
    assert.ok(r.ledgerEntries > 20);
    assert.equal((await audits('votes.reconcile', S.compA)).length, 1);
  });

  test('detects a tampered aggregate', async () => {
    const real = await total(S.k2);
    await ctx.db.doc(`contestants/${S.k2}`).update({ approvedVoteTotal: real + 1000 });
    const r = ok(await call('voteReconcile', { competitionId: S.compA }, SUPER));
    assert.equal(r.ok, false);
    assert.equal(r.mismatches, 1);
    const row = r.contestants.find((x) => x.contestantId === S.k2);
    assert.deepEqual([row.stored, row.ledger, row.ok], [real + 1000, real, false]);
    await ctx.db.doc(`contestants/${S.k2}`).update({ approvedVoteTotal: real });
    assert.equal(ok(await call('voteReconcile', { competitionId: S.compA }, SUPER)).ok, true);
  });
});

describe('expiry and competition locks', () => {
  test('unpaid requests past their deadline expire and can no longer take payment', async () => {
    await ctx.db.doc(`voting_submissions/${S.unpaid.submissionId}`).update({ paymentDueBy: new Date(Date.now() - 60_000) });
    const n = await paymentService.expireOverdueSubmissions({ db: ctx.db, FieldValue: ctx.FieldValue });
    assert.ok(n >= 1);
    assert.equal((await data(`voting_submissions/${S.unpaid.submissionId}`)).status, 'EXPIRED');
    assert.equal(ok(await call('votingLookupStatus', { reference: S.unpaid.paymentReference, phone: PHONE }, voter())).status, 'EXPIRED');
    assert.equal(await paymentService.expireOverdueSubmissions({ db: ctx.db, FieldValue: ctx.FieldValue }), 0, 'second sweep is a no-op');
  });

  test('closed competitions still accept approval of on-time proofs; completed ones are locked', async () => {
    await resetRateLimits();
    const sub = await pending({ competitionId: S.compB, contestantId: S.kb, qty: 4 });
    assert.equal(sub.amountMinor, 20000);
    ok(await call('competitionSetStatus', { competitionId: S.compB, action: 'close' }, SUPER));
    ok(await approve(sub, VER_B));
    assert.equal(await total(S.kb), 4);
    const pub = await data(`public_contestants/${S.kb}`);
    assert.equal(pub.voteTotal, 4, 'COUNTS_ONLY projection updated');
    assert.equal('rank' in pub, false);

    ok(await call('competitionSetStatus', { competitionId: S.compB, action: 'complete' }, SUPER));
    const e = err(await call('paymentReverse', { submissionId: sub.submissionId, reason: 'Late chargeback attempt', confirmation: `REVERSE ${sub.paymentReference}` }, SUPER), 'FAILED_PRECONDITION', /locked/);
    assert.equal(e.details.reason, 'competition-locked');
    err(await call('voteAdjust', { contestantId: S.kb, delta: 1, reason: 'After results were final', requestId: 'req-locked', confirmation: 'ADJUST' }, SUPER), 'FAILED_PRECONDITION', /locked/);
    assert.equal(await total(S.kb), 4);
  });
});
