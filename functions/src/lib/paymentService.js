'use strict';
/**
 * Payment verification engine and vote ledger (Phase 4).
 *
 * Every change to a contestant's vote total happens inside ONE Firestore transaction that also writes:
 *   - an immutable ledger entry in vote_records (deterministic ID → retries and double clicks are no-ops),
 *   - the contestant aggregate (approvedVoteTotal) and the competition aggregate (competition_stats),
 *   - the submission / transaction status change,
 *   - an audit log entry.
 * Either all of it commits or none of it does. Ledger entries are never updated or deleted (rules deny all
 * client writes; this module only ever creates them). A reversal is a new, negative entry.
 *
 * Ledger IDs:  approval_{submissionId}   reversal_{submissionId}   adjust_{requestId}
 * Locks:       unique_keys/approvedBankRef:{normalised ref} — created on approval, never released, so one
 *              bank transfer can credit votes at most once for the lifetime of the platform.
 *
 * Invariant (checked by reconcileCompetition): for every contestant,
 *   approvedVoteTotal === Σ vote_records.votes
 */
const { COLLECTIONS, SUBMISSION_STATUS: SS, COMPETITION_STATUS: CS, CONTESTANT_STATUS, VOTE_ACTION, TRANSACTION_STATUS, RESULT_VISIBILITY } = require('./schema');
const { PERMISSIONS: P } = require('./roles');
const { buildAuditEntry, writeAudit } = require('./audit');
const { toMillis, graceEndsAt } = require('./time');
const { refreshCompetitionProjections, refreshContestantProjection } = require('./projection');
const { fail, HttpsError } = require('./errors');
const v = require('./validation');
const logger = require('firebase-functions/logger');

const APPROVABLE = [SS.PENDING, SS.FLAGGED];
const LOCKED_COMPETITION = [CS.COMPLETED, CS.ARCHIVED];
const MAX_ADJUSTMENT = 1_000_000;

const actorOf = (ctx) => ({ uid: ctx.uid, email: ctx.email, role: ctx.role });
const approvedRefKey = (normalised) => `approvedBankRef:${normalised}`;
const refs = (db, submissionId) => ({
  sub: db.collection(COLLECTIONS.VOTING_SUBMISSIONS).doc(submissionId),
  txn: db.collection(COLLECTIONS.TRANSACTIONS).doc(submissionId),
  approval: db.collection(COLLECTIONS.VOTE_RECORDS).doc(`approval_${submissionId}`),
  reversal: db.collection(COLLECTIONS.VOTE_RECORDS).doc(`reversal_${submissionId}`),
});
const statsRef = (db, competitionId) => db.collection(COLLECTIONS.COMPETITION_STATS).doc(competitionId);

/**
 * Run a transaction, retrying when it loses a contention race (gRPC ABORTED) beyond the SDK's own retries.
 * Safe because every operation here is idempotent: a retry re-reads state and either applies the change
 * once or returns the already-applied result. Exhausted retries surface as `aborted` (client may retry).
 */
async function runTx(db, fn, attempts = 6) {
  for (let i = 1; ; i += 1) {
    try {
      return await db.runTransaction(fn, { maxAttempts: 5 });
    } catch (err) {
      const aborted = err && (err.code === 10 || err.code === 'aborted');
      if (!aborted) throw err;
      if (i >= attempts) throw new HttpsError('aborted', 'The system is busy processing other changes to this contestant. Please try again.');
      await new Promise((r) => setTimeout(r, Math.min(2000, 50 * 2 ** i) * (0.5 + Math.random())));
    }
  }
}

function parseReason(value, field = 'reason', min = 5) {
  return v.cleanString(value, field, { min, max: 500 });
}

/** Ranks depend on every contestant's total, so leaderboards are rewritten as a whole. Never throws. */
async function refreshAfterVoteChange(db, FieldValue, competition, contestantId) {
  try {
    if (competition.resultVisibility === RESULT_VISIBILITY.LIVE_LEADERBOARD) await refreshCompetitionProjections(db, FieldValue, competition.competitionId);
    else await refreshContestantProjection(db, FieldValue, contestantId);
  } catch (err) {
    // The ledger and aggregates are already committed; reconcileCompetition re-syncs projections.
    logger.error('projection refresh failed after vote change', { contestantId, message: err.message });
  }
}

function ledgerEntry({ id, actionType, submission = null, competitionId, contestantId, votes, amountMinor = 0, before, reason = null, ctx, meta, FieldValue }) {
  return {
    voteRecordId: id,
    actionType,
    competitionId,
    contestantId,
    submissionId: submission ? submission.id : null,
    paymentReference: submission ? submission.paymentReference : null,
    votes, // signed: positive credits, negative debits
    amountMinor,
    contestantTotalBefore: before,
    contestantTotalAfter: before + votes,
    reason,
    actorUid: ctx.uid,
    actorEmail: ctx.email || null,
    actorRole: ctx.role || null,
    ipHash: meta && meta.ipHash ? meta.ipHash : null,
    createdAt: FieldValue.serverTimestamp(),
  };
}

// ---------------------------------------------------------------------------
// Approve
// ---------------------------------------------------------------------------

/**
 * Approve a submitted payment and credit its votes exactly once.
 * `expectedAmountMinor` is the amount the verifier saw and confirmed against the bank statement; it must
 * equal the stored, server-computed amount (also guards against acting on a stale screen).
 */
async function approvePayment({ db, FieldValue }, ctx, data, meta) {
  const submissionId = v.validateId(data.submissionId, 'submissionId');
  const expected = v.validateInt(data.expectedAmountMinor, 'expectedAmountMinor', { min: 1, max: 1e12 });
  const note = data.note ? v.cleanString(data.note, 'note', { max: 500, optional: true }) : null;
  const r = refs(db, submissionId);

  const outcome = await runTx(db, async (tx) => {
    const subSnap = await tx.get(r.sub);
    if (!subSnap.exists) throw fail.notFound('Submission not found.');
    const s = subSnap.data();
    ctx.assert(P.PAYMENTS_VERIFY, s.competitionId);

    const normalised = s.bankTransactionRefNormalized;
    const compRef = db.collection(COLLECTIONS.COMPETITIONS).doc(s.competitionId);
    const contRef = db.collection(COLLECTIONS.CONTESTANTS).doc(s.contestantId);
    const [comp, cont, ledger, lock, approvedLock] = await Promise.all([
      tx.get(compRef), tx.get(contRef), tx.get(r.approval),
      normalised ? tx.get(db.collection(COLLECTIONS.UNIQUE_KEYS).doc(`bankRef:${normalised}`)) : null,
      normalised ? tx.get(db.collection(COLLECTIONS.UNIQUE_KEYS).doc(approvedRefKey(normalised))) : null,
    ]);

    // Idempotency: a repeated approval (retry, double click, second verifier) changes nothing.
    if (s.status === SS.APPROVED && ledger.exists) {
      return { already: true, status: SS.APPROVED, votes: s.voteQuantity, contestantTotal: cont.exists ? cont.get('approvedVoteTotal') : null, competition: comp.data() };
    }
    if (!APPROVABLE.includes(s.status)) {
      throw fail.precondition(`Only pending or flagged payments can be approved. This one is ${s.status.toLowerCase().replace('_', ' ')}.`, { reason: 'not-approvable', status: s.status });
    }
    if (ledger.exists) throw fail.precondition('A ledger entry already exists for this submission. Run reconciliation.', { reason: 'integrity' });
    if (expected !== s.amountMinor) {
      throw fail.precondition('The confirmed amount does not match the amount due. Reload the submission, or flag it if the transfer was different.', { reason: 'amount-mismatch' });
    }
    if (!Number.isInteger(s.voteQuantity) || s.voteQuantity < 1 || s.amountMinor !== s.voteQuantity * s.pricePerVoteMinor) {
      throw fail.precondition('Stored amount is inconsistent with the vote quantity. Flag this submission for review.', { reason: 'integrity' });
    }
    if (!comp.exists) throw fail.precondition('Competition no longer exists.', { reason: 'competition-missing' });
    const c = comp.data();
    if (LOCKED_COMPETITION.includes(c.status)) throw fail.precondition('This competition is completed or archived; its results are locked.', { reason: 'competition-locked' });
    if (!s.submittedAt || toMillis(s.submittedAt) > graceEndsAt(c)) {
      throw fail.precondition('Payment proof was not submitted within the voting window and grace period.', { reason: 'outside-grace' });
    }
    if (!cont.exists || cont.get('competitionId') !== s.competitionId) throw fail.precondition('Contestant not found in this competition.', { reason: 'contestant-missing' });
    if (cont.get('status') === CONTESTANT_STATUS.ARCHIVED) {
      throw fail.precondition('This contestant is archived. Restore them before approving, or reject the payment.', { reason: 'contestant-archived' });
    }
    if (!normalised) throw fail.precondition('No bank transaction reference was submitted.', { reason: 'no-bank-reference' });
    if (!lock.exists || lock.get('ownerId') !== submissionId) {
      throw fail.precondition('This bank transaction reference is now attached to another submission.', { reason: 'bank-reference-conflict' });
    }
    if (approvedLock.exists && approvedLock.get('ownerId') !== submissionId) {
      throw fail.exists('This bank transaction reference has already been used for an approved payment. It cannot credit votes twice.', { reason: 'duplicate-bank-reference', field: 'bankTransactionReference' });
    }

    const before = cont.get('approvedVoteTotal') || 0;
    const votes = s.voteQuantity;
    const entry = ledgerEntry({
      id: r.approval.id, actionType: VOTE_ACTION.PAYMENT_APPROVAL, submission: { id: submissionId, paymentReference: s.paymentReference },
      competitionId: s.competitionId, contestantId: s.contestantId, votes, amountMinor: s.amountMinor, before, reason: note, ctx, meta, FieldValue,
    });
    tx.create(r.approval, entry);
    tx.update(contRef, { approvedVoteTotal: before + votes, updatedAt: FieldValue.serverTimestamp() });
    tx.set(statsRef(db, s.competitionId), {
      competitionId: s.competitionId,
      totalVotes: FieldValue.increment(votes),
      paymentVotes: FieldValue.increment(votes),
      approvedAmountMinor: FieldValue.increment(s.amountMinor),
      approvedSubmissions: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    if (!approvedLock.exists) tx.create(approvedLock.ref, { ownerType: 'transaction', ownerId: submissionId, createdAt: FieldValue.serverTimestamp() });
    tx.create(r.txn, {
      transactionId: submissionId, submissionId, competitionId: s.competitionId, contestantId: s.contestantId,
      paymentReference: s.paymentReference, bankTransactionReference: s.bankTransactionReference, bankTransactionRefNormalized: normalised,
      amountMinor: s.amountMinor, voteQuantity: votes, currency: s.currency || 'NGN', bankAccountSnapshot: s.bankAccountSnapshot || null,
      status: TRANSACTION_STATUS.CONFIRMED, verifiedBy: ctx.uid, verifiedByEmail: ctx.email || null, verifiedAt: FieldValue.serverTimestamp(),
      voteRecordId: r.approval.id, reversedAt: null, reversedBy: null, reversalReason: null,
    });
    const update = {
      status: SS.APPROVED, reviewedBy: ctx.uid, reviewedAt: FieldValue.serverTimestamp(), reviewNote: note,
      verifiedAmountMinor: s.amountMinor, voteRecordId: r.approval.id, updatedAt: FieldValue.serverTimestamp(),
    };
    tx.update(r.sub, update);
    writeAudit(db, tx, buildAuditEntry({
      action: 'payment.approve', actor: actorOf(ctx), targetType: 'voting_submission', targetId: submissionId, competitionId: s.competitionId,
      summary: `Approved ${s.paymentReference}: ${votes} votes for #${s.contestantNumber} ${s.contestantName} (${s.amountMinor / 100} NGN)`,
      before: { status: s.status, approvedVoteTotal: before }, after: { status: SS.APPROVED, approvedVoteTotal: before + votes, bankTransactionRefNormalized: normalised }, meta,
    }, FieldValue));
    return { already: false, status: SS.APPROVED, votes, contestantTotal: before + votes, competition: c, contestantId: s.contestantId };
  });

  if (!outcome.already) await refreshAfterVoteChange(db, FieldValue, outcome.competition, outcome.contestantId);
  return { submissionId, status: outcome.status, alreadyApproved: outcome.already, votesCredited: outcome.already ? 0 : outcome.votes, contestantTotal: outcome.contestantTotal };
}

// ---------------------------------------------------------------------------
// Reject / flag
// ---------------------------------------------------------------------------

async function rejectPayment({ db, FieldValue }, ctx, data, meta) {
  const submissionId = v.validateId(data.submissionId, 'submissionId');
  const reason = parseReason(data.reason);
  const r = refs(db, submissionId);
  return runTx(db, async (tx) => {
    const snap = await tx.get(r.sub);
    if (!snap.exists) throw fail.notFound('Submission not found.');
    const s = snap.data();
    ctx.assert(P.PAYMENTS_VERIFY, s.competitionId);
    if (s.status === SS.REJECTED) return { submissionId, status: SS.REJECTED, alreadyRejected: true };
    if (!APPROVABLE.includes(s.status)) {
      throw fail.precondition(`Only pending or flagged payments can be rejected. This one is ${s.status.toLowerCase().replace('_', ' ')}.`, { reason: 'not-rejectable', status: s.status });
    }
    tx.update(r.sub, {
      status: SS.REJECTED, rejectionReason: reason, reviewedBy: ctx.uid, reviewedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
    tx.set(statsRef(db, s.competitionId), { competitionId: s.competitionId, rejectedSubmissions: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    writeAudit(db, tx, buildAuditEntry({
      action: 'payment.reject', actor: actorOf(ctx), targetType: 'voting_submission', targetId: submissionId, competitionId: s.competitionId,
      summary: `Rejected ${s.paymentReference}: ${reason}`, before: { status: s.status }, after: { status: SS.REJECTED, rejectionReason: reason }, meta,
    }, FieldValue));
    return { submissionId, status: SS.REJECTED, alreadyRejected: false };
  });
}

/** Flag for investigation (flagged: true) or return to the queue (flagged: false). Never touches votes. */
async function flagPayment({ db, FieldValue }, ctx, data, meta) {
  const submissionId = v.validateId(data.submissionId, 'submissionId');
  const flagged = data.flagged === undefined ? true : v.validateBoolean(data.flagged, 'flagged');
  const reason = parseReason(data.reason);
  const r = refs(db, submissionId);
  const [from, to] = flagged ? [SS.PENDING, SS.FLAGGED] : [SS.FLAGGED, SS.PENDING];
  return runTx(db, async (tx) => {
    const snap = await tx.get(r.sub);
    if (!snap.exists) throw fail.notFound('Submission not found.');
    const s = snap.data();
    ctx.assert(P.PAYMENTS_VERIFY, s.competitionId);
    if (s.status === to) return { submissionId, status: to, unchanged: true };
    if (s.status !== from) throw fail.precondition(flagged ? 'Only pending payments can be flagged.' : 'Only flagged payments can be returned to the queue.', { reason: 'bad-state', status: s.status });
    tx.update(r.sub, {
      status: to,
      flagReason: flagged ? reason : null,
      flaggedBy: flagged ? ctx.uid : null,
      flaggedAt: flagged ? FieldValue.serverTimestamp() : null,
      updatedAt: FieldValue.serverTimestamp(),
    });
    writeAudit(db, tx, buildAuditEntry({
      action: flagged ? 'payment.flag' : 'payment.unflag', actor: actorOf(ctx), targetType: 'voting_submission', targetId: submissionId, competitionId: s.competitionId,
      summary: `${flagged ? 'Flagged' : 'Unflagged'} ${s.paymentReference}: ${reason}`, before: { status: s.status }, after: { status: to, reason }, meta,
    }, FieldValue));
    return { submissionId, status: to, unchanged: false };
  });
}

// ---------------------------------------------------------------------------
// Reverse an approved payment (new negative ledger entry)
// ---------------------------------------------------------------------------

async function reversePayment({ db, FieldValue }, ctx, data, meta) {
  const submissionId = v.validateId(data.submissionId, 'submissionId');
  const reason = parseReason(data.reason, 'reason', 10);
  const r = refs(db, submissionId);
  const outcome = await runTx(db, async (tx) => {
    const snap = await tx.get(r.sub);
    if (!snap.exists) throw fail.notFound('Submission not found.');
    const s = snap.data();
    ctx.assert(P.VOTES_ADJUST, s.competitionId);
    const expectedPhrase = `REVERSE ${s.paymentReference}`;
    if (String(data.confirmation || '').trim().toUpperCase() !== expectedPhrase) {
      throw fail.invalid(`Type “${expectedPhrase}” to confirm the reversal.`, { field: 'confirmation' });
    }
    const compRef = db.collection(COLLECTIONS.COMPETITIONS).doc(s.competitionId);
    const contRef = db.collection(COLLECTIONS.CONTESTANTS).doc(s.contestantId);
    const [comp, cont, approval, reversal, txn] = await Promise.all([tx.get(compRef), tx.get(contRef), tx.get(r.approval), tx.get(r.reversal), tx.get(r.txn)]);
    if (s.status === SS.REVERSED && reversal.exists) return { already: true, competition: comp.data(), contestantTotal: cont.get('approvedVoteTotal') };
    if (s.status !== SS.APPROVED || !approval.exists) throw fail.precondition('Only approved payments can be reversed.', { reason: 'not-reversible', status: s.status });
    if (reversal.exists) throw fail.precondition('A reversal entry already exists. Run reconciliation.', { reason: 'integrity' });
    if (comp.exists && LOCKED_COMPETITION.includes(comp.get('status'))) throw fail.precondition('This competition is completed or archived; its results are locked.', { reason: 'competition-locked' });
    const votes = approval.get('votes');
    const amount = approval.get('amountMinor');
    const before = cont.get('approvedVoteTotal') || 0;
    if (before - votes < 0) throw fail.precondition('Reversal would make the vote total negative. Run reconciliation.', { reason: 'integrity' });

    tx.create(r.reversal, ledgerEntry({
      id: r.reversal.id, actionType: VOTE_ACTION.REVERSAL, submission: { id: submissionId, paymentReference: s.paymentReference },
      competitionId: s.competitionId, contestantId: s.contestantId, votes: -votes, amountMinor: -amount, before, reason, ctx, meta, FieldValue,
    }));
    tx.update(contRef, { approvedVoteTotal: before - votes, updatedAt: FieldValue.serverTimestamp() });
    tx.set(statsRef(db, s.competitionId), {
      competitionId: s.competitionId,
      totalVotes: FieldValue.increment(-votes),
      paymentVotes: FieldValue.increment(-votes),
      approvedAmountMinor: FieldValue.increment(-amount),
      reversedSubmissions: FieldValue.increment(1),
      reversedVotes: FieldValue.increment(votes),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    if (txn.exists) tx.update(r.txn, { status: TRANSACTION_STATUS.REVERSED, reversedAt: FieldValue.serverTimestamp(), reversedBy: ctx.uid, reversalReason: reason });
    tx.update(r.sub, {
      status: SS.REVERSED, reversalReason: reason, reversedBy: ctx.uid, reversedAt: FieldValue.serverTimestamp(), reversalRecordId: r.reversal.id, updatedAt: FieldValue.serverTimestamp(),
    });
    writeAudit(db, tx, buildAuditEntry({
      action: 'payment.reverse', actor: actorOf(ctx), targetType: 'voting_submission', targetId: submissionId, competitionId: s.competitionId,
      summary: `Reversed ${s.paymentReference}: −${votes} votes from #${s.contestantNumber} ${s.contestantName}. ${reason}`,
      before: { status: s.status, approvedVoteTotal: before }, after: { status: SS.REVERSED, approvedVoteTotal: before - votes }, meta,
    }, FieldValue));
    return { already: false, competition: comp.data(), contestantTotal: before - votes, votes, contestantId: s.contestantId };
  });
  if (!outcome.already && outcome.competition) await refreshAfterVoteChange(db, FieldValue, outcome.competition, outcome.contestantId);
  return { submissionId, status: SS.REVERSED, alreadyReversed: outcome.already, votesRemoved: outcome.already ? 0 : outcome.votes, contestantTotal: outcome.contestantTotal };
}

// ---------------------------------------------------------------------------
// Manual vote adjustment
// ---------------------------------------------------------------------------

/**
 * Add or remove votes outside the payment flow (corrections, approved offline payments, penalties).
 * `requestId` is generated by the client per dialog; a retry with the same ID returns the original
 * entry instead of adjusting twice.
 */
async function adjustVotes({ db, FieldValue }, ctx, data, meta) {
  const contestantId = v.validateId(data.contestantId, 'contestantId');
  const requestId = v.validateId(data.requestId, 'requestId');
  const delta = v.validateInt(data.delta, 'delta', { min: -MAX_ADJUSTMENT, max: MAX_ADJUSTMENT });
  if (delta === 0) throw fail.invalid('The adjustment cannot be zero.', { field: 'delta' });
  const reason = parseReason(data.reason, 'reason', 10);
  if (String(data.confirmation || '').trim().toUpperCase() !== 'ADJUST') throw fail.invalid('Type “ADJUST” to confirm.', { field: 'confirmation' });

  const contRef = db.collection(COLLECTIONS.CONTESTANTS).doc(contestantId);
  const entryRef = db.collection(COLLECTIONS.VOTE_RECORDS).doc(`adjust_${requestId}`);
  const outcome = await runTx(db, async (tx) => {
    const [cont, existing] = await Promise.all([tx.get(contRef), tx.get(entryRef)]);
    if (!cont.exists) throw fail.notFound('Contestant not found.');
    const competitionId = cont.get('competitionId');
    ctx.assert(P.VOTES_ADJUST, competitionId);
    if (existing.exists) {
      if (existing.get('contestantId') !== contestantId || existing.get('votes') !== delta) {
        throw fail.exists('This request ID was already used for a different adjustment.', { reason: 'request-id-reused' });
      }
      return { already: true, competitionId, contestantTotal: cont.get('approvedVoteTotal') };
    }
    const comp = await tx.get(db.collection(COLLECTIONS.COMPETITIONS).doc(competitionId));
    if (comp.exists && LOCKED_COMPETITION.includes(comp.get('status'))) throw fail.precondition('This competition is completed or archived; its results are locked.', { reason: 'competition-locked' });
    const before = cont.get('approvedVoteTotal') || 0;
    if (before + delta < 0) throw fail.precondition(`The contestant has only ${before} votes; the total cannot go below zero.`, { reason: 'negative-total', field: 'delta' });
    tx.create(entryRef, ledgerEntry({ id: entryRef.id, actionType: VOTE_ACTION.ADJUSTMENT, competitionId, contestantId, votes: delta, before, reason, ctx, meta, FieldValue }));
    tx.update(contRef, { approvedVoteTotal: before + delta, updatedAt: FieldValue.serverTimestamp() });
    tx.set(statsRef(db, competitionId), {
      competitionId, totalVotes: FieldValue.increment(delta), adjustmentVotes: FieldValue.increment(delta), adjustments: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    writeAudit(db, tx, buildAuditEntry({
      action: 'votes.adjust', actor: actorOf(ctx), targetType: 'contestant', targetId: contestantId, competitionId,
      summary: `${delta > 0 ? 'Added' : 'Removed'} ${Math.abs(delta)} votes ${delta > 0 ? 'to' : 'from'} #${cont.get('contestantNumber')} ${cont.get('fullName')}: ${reason}`,
      before: { approvedVoteTotal: before }, after: { approvedVoteTotal: before + delta }, meta,
    }, FieldValue));
    return { already: false, competitionId, competition: comp.data(), contestantTotal: before + delta };
  });
  if (!outcome.already && outcome.competition) await refreshAfterVoteChange(db, FieldValue, outcome.competition, contestantId);
  return { contestantId, voteRecordId: entryRef.id, alreadyApplied: outcome.already, contestantTotal: outcome.contestantTotal };
}

// ---------------------------------------------------------------------------
// Reconciliation — read-only integrity check of ledger vs aggregates
// ---------------------------------------------------------------------------

async function sumLedger(db, competitionId) {
  const sums = new Map();
  let total = 0;
  let count = 0;
  let last = null;
  for (;;) {
    let q = db.collection(COLLECTIONS.VOTE_RECORDS).where('competitionId', '==', competitionId).orderBy('__name__').limit(1000);
    if (last) q = q.startAfter(last);
    const page = await q.get();
    page.docs.forEach((d) => {
      const votes = d.get('votes') || 0;
      sums.set(d.get('contestantId'), (sums.get(d.get('contestantId')) || 0) + votes);
      total += votes;
      count += 1;
    });
    if (page.size < 1000) break;
    last = page.docs[page.docs.length - 1];
  }
  return { sums, total, count };
}

async function reconcileCompetition({ db, FieldValue }, ctx, competitionId, meta, { audit = true } = {}) {
  if (ctx) ctx.assert(P.REPORTS_COMPETITION, competitionId);
  const comp = await db.collection(COLLECTIONS.COMPETITIONS).doc(competitionId).get();
  if (!comp.exists) throw fail.notFound('Competition not found.');
  const [{ sums, total, count }, contestants, stats] = await Promise.all([
    sumLedger(db, competitionId),
    db.collection(COLLECTIONS.CONTESTANTS).where('competitionId', '==', competitionId).get(),
    statsRef(db, competitionId).get(),
  ]);
  const rows = contestants.docs.map((d) => {
    const stored = d.get('approvedVoteTotal') || 0;
    const ledger = sums.get(d.id) || 0;
    return { contestantId: d.id, contestantNumber: d.get('contestantNumber'), fullName: d.get('fullName'), stored, ledger, ok: stored === ledger };
  });
  const orphanContestantIds = [...sums.keys()].filter((id) => !contestants.docs.some((d) => d.id === id));
  const statsTotal = stats.exists ? stats.get('totalVotes') || 0 : 0;
  const mismatches = rows.filter((x) => !x.ok);
  const result = {
    competitionId, ledgerEntries: count, ledgerTotal: total, statsTotal, statsOk: statsTotal === total,
    contestants: rows, mismatches: mismatches.length, orphanContestantIds, ok: !mismatches.length && statsTotal === total && !orphanContestantIds.length,
  };
  await refreshCompetitionProjections(db, FieldValue, competitionId).catch((e) => logger.error('projection refresh failed', { message: e.message }));
  if (audit) {
    const batch = db.batch();
    writeAudit(db, batch, buildAuditEntry({
      action: 'votes.reconcile', actor: ctx ? actorOf(ctx) : null, targetType: 'competition', targetId: competitionId, competitionId,
      summary: result.ok ? `Reconciliation OK: ${total} votes across ${count} ledger entries` : `Reconciliation found ${mismatches.length} mismatched contestant(s)${result.statsOk ? '' : ' and a stats mismatch'}`,
      before: null, after: { ok: result.ok, ledgerTotal: total, statsTotal, mismatches: mismatches.length }, meta: meta || {},
    }, FieldValue));
    await batch.commit();
  }
  if (!result.ok) logger.error('vote ledger reconciliation mismatch', { competitionId, mismatches: mismatches.length, statsTotal, ledgerTotal: total });
  return result;
}

// ---------------------------------------------------------------------------
// Expiry of unpaid submissions (called by the lifecycle sweep)
// ---------------------------------------------------------------------------

async function expireOverdueSubmissions({ db, FieldValue }, now = Date.now(), max = 300) {
  const snap = await db.collection(COLLECTIONS.VOTING_SUBMISSIONS)
    .where('status', '==', SS.AWAITING_PAYMENT).where('paymentDueBy', '<', new Date(now)).limit(max).get();
  let expired = 0;
  for (const d of snap.docs) {
    const changed = await runTx(db, async (tx) => {
      const s = await tx.get(d.ref);
      if (!s.exists || s.get('status') !== SS.AWAITING_PAYMENT || toMillis(s.get('paymentDueBy')) >= now) return false;
      tx.update(d.ref, { status: SS.EXPIRED, expiredAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      return true;
    });
    if (changed) expired += 1;
  }
  return expired;
}

module.exports = {
  approvePayment, rejectPayment, flagPayment, reversePayment, adjustVotes, reconcileCompetition, expireOverdueSubmissions, sumLedger,
  approvedRefKey, MAX_ADJUSTMENT, runTx,
};
