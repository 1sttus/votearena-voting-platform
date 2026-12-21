'use strict';
/**
 * Central bank accounts that voters transfer to. Only display details are stored — never banking
 * credentials. Submissions keep a snapshot of the account they were shown, so editing an account never
 * rewrites historical payment instructions.
 */
const { COLLECTIONS, BANK_ACCOUNT_MODE } = require('./schema');
const v = require('./validation');
const { getGlobalSettings } = require('./settings');
const { buildAuditEntry, writeAudit } = require('./audit');
const { fail } = require('./errors');

const SCOPES = ['PLATFORM', 'COMPETITION'];

function parseBankAccount(data, { partial = false } = {}) {
  v.requireObject(data);
  const need = (k) => !partial || data[k] !== undefined;
  const out = {};
  if (need('bankName')) out.bankName = v.cleanString(data.bankName, 'bankName', { min: 2, max: 80 });
  if (need('accountName')) out.accountName = v.cleanString(data.accountName, 'accountName', { min: 3, max: 120 });
  if (need('accountNumber')) {
    const n = String(data.accountNumber ?? '').replace(/\s/g, '');
    if (!/^\d{10}$/.test(n)) throw new v.ValidationError('Account number must be a 10-digit NUBAN.', 'accountNumber');
    out.accountNumber = n;
  }
  if (need('scope')) out.scope = v.validateEnum(data.scope ?? 'PLATFORM', SCOPES, 'scope');
  if (data.competitionId !== undefined) out.competitionId = data.competitionId ? v.validateId(data.competitionId, 'competitionId') : null;
  if (data.label !== undefined) out.label = v.cleanString(data.label, 'label', { max: 60, optional: true });
  return out;
}

/** Display snapshot stored on a submission. */
function snapshotOf(id, a) {
  return { bankAccountId: id, bankName: a.bankName, accountName: a.accountName, accountNumber: a.accountNumber };
}

/**
 * The account voters of `competition` should pay into, or null.
 * PLATFORM mode → the platform account. PER_COMPETITION mode → the competition's own account, falling
 * back to the platform account when the competition has none.
 */
async function resolveBankAccount(db, competition, settings = null) {
  const s = settings || await getGlobalSettings(db);
  const candidates = [];
  if (s.bankAccountMode === BANK_ACCOUNT_MODE.PER_COMPETITION && competition.bankAccountId) candidates.push(competition.bankAccountId);
  if (s.platformBankAccountId) candidates.push(s.platformBankAccountId);
  for (const id of candidates) {
    const snap = await db.collection(COLLECTIONS.BANK_ACCOUNTS).doc(id).get();
    if (snap.exists && snap.get('status') === 'ACTIVE') return { id, ...snap.data() };
  }
  return null;
}

const actorOf = (ctx) => ({ uid: ctx.uid, email: ctx.email, role: ctx.role });

async function createBankAccount({ db, FieldValue }, ctx, data, meta) {
  const fields = parseBankAccount(data);
  if (fields.scope === 'COMPETITION' && !fields.competitionId) throw fail.invalid('Choose the competition this account belongs to.', { field: 'competitionId' });
  if (fields.scope === 'PLATFORM') fields.competitionId = null;
  const ref = db.collection(COLLECTIONS.BANK_ACCOUNTS).doc();
  await db.runTransaction(async (tx) => {
    if (fields.competitionId && !(await tx.get(db.collection(COLLECTIONS.COMPETITIONS).doc(fields.competitionId))).exists) {
      throw fail.invalid('Competition not found.', { field: 'competitionId' });
    }
    const doc = { bankAccountId: ref.id, label: '', ...fields, status: 'ACTIVE', createdBy: ctx.uid, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
    tx.create(ref, doc);
    writeAudit(db, tx, buildAuditEntry({
      action: 'bank_account.create', actor: actorOf(ctx), targetType: 'bank_account', targetId: ref.id, competitionId: fields.competitionId || null,
      summary: `Added bank account ${fields.bankName} ••${fields.accountNumber.slice(-4)}`, before: null, after: doc, meta,
    }, FieldValue));
  });
  return ref.id;
}

async function updateBankAccount({ db, FieldValue }, ctx, id, data, meta) {
  const fields = parseBankAccount(data, { partial: true });
  delete fields.scope; delete fields.competitionId; // scope is fixed at creation
  if (!Object.keys(fields).length) throw fail.invalid('No changes supplied.');
  const ref = db.collection(COLLECTIONS.BANK_ACCOUNTS).doc(id);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw fail.notFound('Bank account not found.');
    tx.update(ref, { ...fields, updatedAt: FieldValue.serverTimestamp() });
    writeAudit(db, tx, buildAuditEntry({
      action: 'bank_account.update', actor: actorOf(ctx), targetType: 'bank_account', targetId: id, competitionId: snap.get('competitionId') || null,
      summary: `Updated bank account ${snap.get('bankName')} ••${snap.get('accountNumber').slice(-4)}`, before: snap.data(), after: { ...snap.data(), ...fields }, meta,
    }, FieldValue));
  });
}

async function setBankAccountStatus({ db, FieldValue }, ctx, id, status, meta) {
  v.validateEnum(status, ['ACTIVE', 'INACTIVE'], 'status');
  const ref = db.collection(COLLECTIONS.BANK_ACCOUNTS).doc(id);
  const settingsRef = db.collection(COLLECTIONS.PLATFORM_SETTINGS).doc('global');
  await db.runTransaction(async (tx) => {
    const [snap, settings] = await Promise.all([tx.get(ref), tx.get(settingsRef)]);
    if (!snap.exists) throw fail.notFound('Bank account not found.');
    if (snap.get('status') === status) throw fail.precondition(`Account is already ${status.toLowerCase()}.`);
    if (status === 'INACTIVE' && settings.exists && settings.get('platformBankAccountId') === id) {
      throw fail.precondition('This is the platform payment account. Choose another platform account in Platform Settings first.');
    }
    tx.update(ref, { status, updatedAt: FieldValue.serverTimestamp() });
    writeAudit(db, tx, buildAuditEntry({
      action: status === 'ACTIVE' ? 'bank_account.activate' : 'bank_account.deactivate', actor: actorOf(ctx), targetType: 'bank_account', targetId: id,
      competitionId: snap.get('competitionId') || null,
      summary: `${status === 'ACTIVE' ? 'Activated' : 'Deactivated'} bank account ${snap.get('bankName')} ••${snap.get('accountNumber').slice(-4)}`,
      before: { status: snap.get('status') }, after: { status }, meta,
    }, FieldValue));
  });
}

module.exports = { parseBankAccount, snapshotOf, resolveBankAccount, createBankAccount, updateBankAccount, setBankAccountStatus };
