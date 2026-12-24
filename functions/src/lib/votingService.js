'use strict';
/**
 * Public voting workflow (Phase 3). No votes are credited here — submissions only become votes when an
 * administrator approves the payment (Phase 4).
 *
 *   1. createSubmission   server validates competition window, contestant, quantity; computes the amount;
 *                         issues a unique payment reference; snapshots the bank account → AWAITING_PAYMENT
 *   2. submitPayment      voter supplies the bank transaction reference (+ optional receipt) → PENDING;
 *                         verifiers are notified. A bank reference can back only one live submission.
 *   3. lookupStatus       reference + phone number → sanitised status (never other voters' data)
 */
const crypto = require('node:crypto');
const { COLLECTIONS, SUBMISSION_STATUS: SS, CONTESTANT_STATUS, COMPETITION_STATUS } = require('./schema');
const v = require('./validation');
const { isVotingOpen, votingPhase, graceEndsAt, toMillis, HOUR } = require('./time');
const { generatePaymentReference, normalisePaymentReference } = require('./references');
const { resolveBankAccount, snapshotOf } = require('./bankAccountService');
const { validateUploadedFile, RECEIPT_TYPES } = require('./storageAssets');
const { saltedHash } = require('./hash');
const { fail } = require('./errors');
const logger = require('firebase-functions/logger');

const PAYMENT_WINDOW_MS = 48 * HOUR;

const lookupHash = (reference, phoneE164) => saltedHash(`lookup|${reference}|${phoneE164}`);

function parseCreateInput(data) {
  v.requireObject(data);
  if (data.website) throw new v.ValidationError('Invalid submission.', 'website'); // honeypot field
  const voter = v.requireObject(data.voter, 'voter');
  if (data.consent !== true) throw new v.ValidationError('Please accept the voting terms.', 'consent');
  return {
    competitionId: v.validateId(data.competitionId, 'competitionId'),
    contestantId: v.validateId(data.contestantId, 'contestantId'),
    voteQuantity: v.validateInt(data.voteQuantity, 'voteQuantity', { min: 1, max: 100000 }),
    voter: {
      fullName: v.cleanString(voter.fullName, 'fullName', { min: 2, max: 100 }),
      phone: v.validateNigerianPhone(voter.phone, 'phone'),
      email: v.validateEmail(voter.email ?? '', 'email', { optional: true }),
    },
  };
}

function publicView(id, s) {
  return {
    submissionId: id,
    paymentReference: s.paymentReference,
    competitionId: s.competitionId,
    competitionTitle: s.competitionTitle,
    contestantName: s.contestantName,
    contestantNumber: s.contestantNumber,
    voteQuantity: s.voteQuantity,
    pricePerVoteMinor: s.pricePerVoteMinor,
    amountMinor: s.amountMinor,
    currency: s.currency,
    bankAccount: s.bankAccountSnapshot ? {
      bankName: s.bankAccountSnapshot.bankName, accountName: s.bankAccountSnapshot.accountName, accountNumber: s.bankAccountSnapshot.accountNumber,
    } : null,
    paymentDueBy: s.paymentDueBy ? new Date(toMillis(s.paymentDueBy)).toISOString() : null,
  };
}

async function createSubmission({ db, FieldValue }, { uid, data }) {
  const input = parseCreateInput(data);
  const compRef = db.collection(COLLECTIONS.COMPETITIONS).doc(input.competitionId);
  const compPre = await compRef.get();
  if (!compPre.exists || compPre.get('isPublic') !== true) throw fail.notFound('Competition not found.');
  const bank = await resolveBankAccount(db, compPre.data());
  if (!bank) throw fail.precondition('Payments are not yet open for this competition. Please check back soon.');

  const ref = db.collection(COLLECTIONS.VOTING_SUBMISSIONS).doc();
  const doc = await db.runTransaction(async (tx) => {
    const contRef = db.collection(COLLECTIONS.CONTESTANTS).doc(input.contestantId);
    const [comp, cont] = await Promise.all([tx.get(compRef), tx.get(contRef)]);
    const c = comp.data();
    const now = Date.now(); // authoritative server time
    const phase = votingPhase(c, now);
    if (!isVotingOpen(c, now)) {
      throw fail.precondition(phase === 'UPCOMING' ? 'Voting has not started yet for this competition.' : 'Voting has closed for this competition.', { reason: `voting-${phase.toLowerCase()}` });
    }
    if (!cont.exists || cont.get('competitionId') !== input.competitionId || cont.get('status') !== CONTESTANT_STATUS.ACTIVE) {
      throw fail.invalid('This contestant is not available for voting.', { field: 'contestantId' });
    }
    if (input.voteQuantity < c.minVoteQuantity || input.voteQuantity > c.maxVoteQuantity) {
      throw fail.invalid(`Votes per payment must be between ${c.minVoteQuantity} and ${c.maxVoteQuantity}.`, { field: 'voteQuantity' });
    }
    // The browser's amount is never trusted: price comes from the competition record.
    const amountMinor = v.calculateAmountMinor(input.voteQuantity, c.pricePerVoteMinor);

    let reference = null;
    for (let i = 0; i < 5 && !reference; i += 1) {
      const candidate = generatePaymentReference();
      if (!(await tx.get(db.collection(COLLECTIONS.UNIQUE_KEYS).doc(`payRef:${candidate}`))).exists) reference = candidate;
    }
    if (!reference) throw fail.internal('Could not allocate a payment reference. Please try again.');

    const record = {
      submissionId: ref.id,
      paymentReference: reference,
      competitionId: input.competitionId,
      contestantId: input.contestantId,
      competitionTitle: c.title,
      competitionSlug: c.slug,
      contestantName: cont.get('fullName'),
      contestantNumber: cont.get('contestantNumber'),
      voteQuantity: input.voteQuantity,
      pricePerVoteMinor: c.pricePerVoteMinor,
      amountMinor,
      currency: c.currency || 'NGN',
      voter: input.voter,
      voterUid: uid,
      lookupKeyHash: lookupHash(reference, input.voter.phone),
      bankAccountSnapshot: snapshotOf(bank.id, bank),
      bankTransactionReference: null,
      bankTransactionRefNormalized: null,
      payerName: null,
      receiptPath: null,
      status: SS.AWAITING_PAYMENT,
      rejectionReason: null,
      flagReason: null,
      reviewedBy: null,
      reviewedAt: null,
      approvedVoteRecordId: null,
      paymentDueBy: new Date(Math.min(now + PAYMENT_WINDOW_MS, graceEndsAt(c))),
      createdAt: FieldValue.serverTimestamp(),
      submittedAt: null,
      updatedAt: FieldValue.serverTimestamp(),
    };
    tx.create(ref, record);
    tx.create(db.collection(COLLECTIONS.UNIQUE_KEYS).doc(`payRef:${reference}`), { ownerType: 'submission', ownerId: ref.id, createdAt: FieldValue.serverTimestamp() });
    return record;
  });
  return publicView(ref.id, doc);
}

function parsePaymentInput(data) {
  v.requireObject(data);
  const bankTransactionReference = v.cleanString(data.bankTransactionReference, 'bankTransactionReference', { min: 4, max: 60 });
  const normalized = v.normaliseBankReference(bankTransactionReference);
  if (normalized.length < 4) throw new v.ValidationError('Enter the transaction reference exactly as it appears on your bank receipt.', 'bankTransactionReference');
  return {
    submissionId: v.validateId(data.submissionId, 'submissionId'),
    bankTransactionReference,
    normalized,
    payerName: v.cleanString(data.payerName ?? '', 'payerName', { max: 100, optional: true }),
    receiptPath: data.receiptPath ? String(data.receiptPath) : null,
    phone: data.phone ? v.validateNigerianPhone(data.phone, 'phone') : null,
  };
}

// REVERSED keeps its reference too: a transfer that was credited and then reversed can never back another vote.
const LIVE_STATUSES = [SS.AWAITING_PAYMENT, SS.PENDING, SS.APPROVED, SS.FLAGGED, SS.REVERSED];

async function submitPayment({ db, storage, FieldValue }, { uid, data }) {
  const input = parsePaymentInput(data);
  const subRef = db.collection(COLLECTIONS.VOTING_SUBMISSIONS).doc(input.submissionId);
  const pre = await subRef.get();
  if (!pre.exists) throw fail.notFound('Submission not found.');
  const owner = pre.get('voterUid') === uid
    || (input.phone && safeEqual(pre.get('lookupKeyHash'), lookupHash(pre.get('paymentReference'), input.phone)));
  if (!owner) throw fail.notFound('Submission not found.');
  const receipt = input.receiptPath
    ? await validateUploadedFile(storage, input.receiptPath, `receipts/${pre.get('competitionId')}/${input.submissionId}/`, { types: RECEIPT_TYPES, field: 'receipt' })
    : null;

  const result = await db.runTransaction(async (tx) => {
    const lockRef = db.collection(COLLECTIONS.UNIQUE_KEYS).doc(`bankRef:${input.normalized}`);
    const [sub, comp, lock] = await Promise.all([
      tx.get(subRef), tx.get(db.collection(COLLECTIONS.COMPETITIONS).doc(pre.get('competitionId'))), tx.get(lockRef),
    ]);
    const s = sub.data();
    if (s.status !== SS.AWAITING_PAYMENT) throw fail.precondition('Payment details have already been submitted for this reference.');
    const c = comp.exists ? comp.data() : null;
    // A completed or archived competition can no longer approve payments, so never accept new proof for it.
    if (!c || [COMPETITION_STATUS.COMPLETED, COMPETITION_STATUS.ARCHIVED].includes(c.status) || Date.now() > graceEndsAt(c)) {
      throw fail.precondition('The payment window for this competition has closed.');
    }
    // Enforce the per-submission deadline here too: the expiry sweep runs periodically, not instantly.
    if (s.paymentDueBy && Date.now() > toMillis(s.paymentDueBy)) {
      throw fail.precondition('This payment reference has expired. Please start a new vote to get a fresh reference.');
    }
    if (lock.exists && lock.get('ownerId') !== input.submissionId) {
      const other = await tx.get(db.collection(COLLECTIONS.VOTING_SUBMISSIONS).doc(lock.get('ownerId')));
      if (other.exists && LIVE_STATUSES.includes(other.get('status'))) {
        throw fail.exists('This bank transaction reference has already been submitted. Each transfer can only be used once.', { field: 'bankTransactionReference' });
      }
    }
    tx.set(lockRef, { ownerType: 'submission', ownerId: input.submissionId, createdAt: FieldValue.serverTimestamp() });
    const update = {
      status: SS.PENDING,
      bankTransactionReference: input.bankTransactionReference,
      bankTransactionRefNormalized: input.normalized,
      payerName: input.payerName || null,
      receiptPath: receipt ? receipt.path : null,
      submittedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    tx.update(subRef, update);
    return { ...s, ...update };
  });

  await notifyVerifiers(db, FieldValue, input.submissionId, result).catch((err) => logger.error('notifyVerifiers failed', { message: err.message }));
  return { submissionId: input.submissionId, paymentReference: result.paymentReference, status: SS.PENDING };
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** Public labels — FLAGGED is shown as "Under review" so investigation is not tipped off. */
const PUBLIC_STATUS = {
  AWAITING_PAYMENT: 'AWAITING_PAYMENT', PENDING: 'PENDING', APPROVED: 'APPROVED', REJECTED: 'REJECTED', FLAGGED: 'PENDING', CANCELLED: 'CANCELLED', EXPIRED: 'EXPIRED', REVERSED: 'REVERSED',
};

async function lookupStatus({ db }, data) {
  v.requireObject(data);
  const reference = normalisePaymentReference(data.reference);
  const phone = v.validateNigerianPhone(data.phone, 'phone');
  const notFound = () => fail.notFound('No payment matches that reference and phone number.');
  if (!reference) throw notFound();
  const snap = await db.collection(COLLECTIONS.VOTING_SUBMISSIONS).where('paymentReference', '==', reference).limit(1).get();
  const expected = lookupHash(reference, phone);
  if (snap.empty || !safeEqual(snap.docs[0].get('lookupKeyHash'), expected)) throw notFound();
  const d = snap.docs[0];
  const s = d.data();
  const iso = (t) => (t ? new Date(toMillis(t)).toISOString() : null);
  return {
    ...publicView(d.id, s),
    bankAccount: s.status === SS.AWAITING_PAYMENT ? publicView(d.id, s).bankAccount : null,
    status: PUBLIC_STATUS[s.status] || s.status,
    rejectionReason: s.status === SS.REJECTED ? s.rejectionReason || null : null,
    createdAt: iso(s.createdAt),
    submittedAt: iso(s.submittedAt),
    reviewedAt: [SS.APPROVED, SS.REJECTED, SS.REVERSED].includes(s.status) ? iso(s.reviewedAt) : null,
  };
}

/** In-app notification for each active administrator who can verify payments for the competition. */
async function notifyVerifiers(db, FieldValue, submissionId, s) {
  const admins = await db.collection(COLLECTIONS.ADMINS)
    .where('permissions', 'array-contains', 'payments.verify')
    .where('status', '==', 'ACTIVE')
    .get();
  const recipients = admins.docs.filter((d) => d.get('allCompetitions') === true || (d.get('competitionIds') || []).includes(s.competitionId));
  if (!recipients.length) return 0;
  const batch = db.batch();
  const amount = new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 0 }).format(s.amountMinor / 100);
  for (const r of recipients.slice(0, 450)) {
    batch.set(db.collection(COLLECTIONS.NOTIFICATIONS).doc(), {
      type: 'PAYMENT_SUBMITTED', channel: 'IN_APP', recipientUid: r.id, competitionId: s.competitionId,
      title: 'New payment awaiting verification',
      body: `${s.paymentReference}: ${s.voteQuantity} votes for ${s.contestantName} (${amount}) — ${s.competitionTitle}`,
      data: { submissionId, paymentReference: s.paymentReference },
      status: 'SENT', attempts: 1, readAt: null, createdAt: FieldValue.serverTimestamp(),
    });
  }
  await batch.commit();
  return recipients.length;
}

module.exports = {
  PAYMENT_WINDOW_MS, lookupHash, parseCreateInput, parsePaymentInput, createSubmission, submitPayment, lookupStatus, notifyVerifiers, publicView, PUBLIC_STATUS,
};
