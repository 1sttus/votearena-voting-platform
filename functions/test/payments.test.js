'use strict';
/** Unit tests for the Phase 4 payment engine's pure parts (no emulator). Emulator tests: tests/integration/payments.test.js */
const test = require('node:test');
const assert = require('node:assert/strict');
const svc = require('../src/lib/paymentService');

const ctx = { uid: 'u1', email: 'a@b.c', role: 'SUPER_ADMIN', assert: () => {} };
const noDb = { db: { runTransaction: () => { throw new Error('must validate before touching the database'); } }, FieldValue: {} };
const code = (c) => (err) => { assert.equal(err.code, c); return true; };

test('runTx retries contention (ABORTED) and returns the result', async () => {
  let calls = 0;
  const db = { runTransaction: async () => { calls += 1; if (calls < 3) { const e = new Error('lock timeout'); e.code = 10; throw e; } return 'ok'; } };
  assert.equal(await svc.runTx(db, async () => {}), 'ok');
  assert.equal(calls, 3);
});

test('runTx gives up after its attempts with a retryable aborted error', async () => {
  let calls = 0;
  const db = { runTransaction: async () => { calls += 1; const e = new Error('lock timeout'); e.code = 10; throw e; } };
  await assert.rejects(svc.runTx(db, async () => {}, 2), code('aborted'));
  assert.equal(calls, 2);
});

test('runTx never retries business errors', async () => {
  let calls = 0;
  const db = { runTransaction: async () => { calls += 1; const e = new Error('nope'); e.code = 'failed-precondition'; throw e; } };
  await assert.rejects(svc.runTx(db, async () => {}), /nope/);
  assert.equal(calls, 1);
});

test('approve validates input before any database access', async () => {
  await assert.rejects(svc.approvePayment(noDb, ctx, { submissionId: 'a/b', expectedAmountMinor: 100 }), /submissionId/);
  await assert.rejects(svc.approvePayment(noDb, ctx, { submissionId: 's1' }), /expectedAmountMinor/);
  await assert.rejects(svc.approvePayment(noDb, ctx, { submissionId: 's1', expectedAmountMinor: 0 }), /expectedAmountMinor/);
  await assert.rejects(svc.approvePayment(noDb, ctx, { submissionId: 's1', expectedAmountMinor: 1.5 }), /expectedAmountMinor/);
});

test('reject, flag and reverse require reasons', async () => {
  await assert.rejects(svc.rejectPayment(noDb, ctx, { submissionId: 's1', reason: 'abc' }), /reason/);
  await assert.rejects(svc.flagPayment(noDb, ctx, { submissionId: 's1', reason: '' }), /reason/);
  await assert.rejects(svc.flagPayment(noDb, ctx, { submissionId: 's1', reason: 'valid reason', flagged: 'yes' }), /flagged/);
  await assert.rejects(svc.reversePayment(noDb, ctx, { submissionId: 's1', reason: 'too short' }), /reason/);
});

test('adjustments: non-zero whole numbers within bounds, reason, request ID and confirmation', async () => {
  const base = { contestantId: 'k1', requestId: 'r1', reason: 'A documented correction', confirmation: 'ADJUST' };
  await assert.rejects(svc.adjustVotes(noDb, ctx, { ...base, delta: 0 }), code('invalid-argument'));
  await assert.rejects(svc.adjustVotes(noDb, ctx, { ...base, delta: 2.5 }), /delta/);
  await assert.rejects(svc.adjustVotes(noDb, ctx, { ...base, delta: svc.MAX_ADJUSTMENT + 1 }), /delta/);
  await assert.rejects(svc.adjustVotes(noDb, ctx, { ...base, delta: 5, requestId: undefined }), /requestId/);
  await assert.rejects(svc.adjustVotes(noDb, ctx, { ...base, delta: 5, reason: 'short' }), /reason/);
  await assert.rejects(svc.adjustVotes(noDb, ctx, { ...base, delta: 5, confirmation: 'yes' }), code('invalid-argument'));
});

test('approved bank reference lock key', () => {
  assert.equal(svc.approvedRefKey('FT123'), 'approvedBankRef:FT123');
});
