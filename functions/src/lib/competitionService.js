'use strict';
/**
 * Competition management: validation, unique slugs, lifecycle state machine, public projections.
 *
 * Lifecycle (status):
 *   DRAFT ──publish──▶ SCHEDULED (start in future) / ACTIVE (window open)
 *   SCHEDULED ──activate──▶ ACTIVE (start moved to now)          [also automatic at startDate]
 *   SCHEDULED/ACTIVE ──close──▶ CLOSED (end moved to now)          [also automatic at endDate]
 *   SCHEDULED/ACTIVE ──unpublish──▶ DRAFT (hidden; only before any submission exists)
 *   CLOSED ──complete──▶ COMPLETED (no unresolved payments)
 *   DRAFT/COMPLETED ──archive──▶ ARCHIVED (hidden from the public)
 *   DRAFT ──delete──▶ removed (only with no contestants and no submissions)
 */
const {
  COLLECTIONS, COMPETITION_STATUS: S, RESULT_VISIBILITY, SUBMISSION_STATUS,
} = require('./schema');
const v = require('./validation');
const { toMillis, votingPhase, HOUR } = require('./time');
const { buildAuditEntry, writeAudit } = require('./audit');
const { refreshCompetitionProjections } = require('./projection');
const { validateUploadedFile, deleteQuietly } = require('./storageAssets');
const { fail } = require('./errors');

const MAX_PRICE_MINOR = 10_000_000 * 100; // ₦10,000,000 per vote
const MAX_VOTES_PER_SUBMISSION = 100_000;
const MAX_DURATION_MS = 366 * 24 * HOUR;
const RESERVED_SLUGS = new Set(['new', 'admin', 'api', 'vote', 'status', 'how-to-vote', 'competitions']);

const EDITABLE_FIELDS = [
  'title', 'slug', 'description', 'startDate', 'endDate', 'gracePeriodHours', 'pricePerVoteMinor',
  'minVoteQuantity', 'maxVoteQuantity', 'resultVisibility', 'bankAccountId', 'allowPublicRegistration',
  'categories', 'featured',
];

function parseDate(value, field) {
  const ms = toMillis(value);
  if (ms === null || typeof value === 'boolean') throw new v.ValidationError(`${field} must be a valid date and time.`, field);
  return new Date(ms);
}

function parseCategories(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new v.ValidationError('categories must be a list.', 'categories');
  const out = [...new Set(value.map((c) => v.cleanString(c, 'categories', { min: 1, max: 40 })))];
  if (out.length > 30) throw new v.ValidationError('At most 30 categories.', 'categories');
  return out;
}

/**
 * Validate a create (full) or update (partial) payload. Returns only recognised, cleaned fields.
 * Cross-field rules (dates, min ≤ max) are checked against `existing` for partial updates.
 */
function parseCompetitionInput(data, { partial = false, existing = {} } = {}) {
  v.requireObject(data);
  const has = (k) => data[k] !== undefined;
  const need = (k) => !partial || has(k);
  const out = {};

  if (need('title')) out.title = v.cleanString(data.title, 'title', { min: 3, max: 120 });
  if (has('slug') && data.slug !== '') {
    const slug = v.slugify(data.slug);
    if (slug.length < 3) throw new v.ValidationError('slug must have at least 3 letters or digits.', 'slug');
    out.slug = slug;
  } else if (!partial) {
    out.slug = v.slugify(out.title);
    if (out.slug.length < 3) throw new v.ValidationError('Title must contain at least 3 letters or digits.', 'title');
  }
  if (out.slug && RESERVED_SLUGS.has(out.slug)) throw new v.ValidationError('That URL is reserved. Choose another.', 'slug');
  if (need('description')) out.description = v.cleanString(data.description ?? '', 'description', { max: 5000, optional: true });
  if (need('startDate')) out.startDate = parseDate(data.startDate, 'startDate');
  if (need('endDate')) out.endDate = parseDate(data.endDate, 'endDate');
  if (need('gracePeriodHours')) out.gracePeriodHours = v.validateInt(data.gracePeriodHours ?? 24, 'gracePeriodHours', { min: 0, max: 720 });
  if (need('pricePerVoteMinor')) out.pricePerVoteMinor = v.validateInt(data.pricePerVoteMinor, 'pricePerVoteMinor', { min: 100, max: MAX_PRICE_MINOR });
  if (need('minVoteQuantity')) out.minVoteQuantity = v.validateInt(data.minVoteQuantity ?? 1, 'minVoteQuantity', { min: 1, max: MAX_VOTES_PER_SUBMISSION });
  if (need('maxVoteQuantity')) out.maxVoteQuantity = v.validateInt(data.maxVoteQuantity ?? 1000, 'maxVoteQuantity', { min: 1, max: MAX_VOTES_PER_SUBMISSION });
  if (need('resultVisibility')) out.resultVisibility = v.validateEnum(data.resultVisibility ?? RESULT_VISIBILITY.LIVE_LEADERBOARD, Object.values(RESULT_VISIBILITY), 'resultVisibility');
  if (has('bankAccountId')) out.bankAccountId = data.bankAccountId === null || data.bankAccountId === '' ? null : v.validateId(data.bankAccountId, 'bankAccountId');
  else if (!partial) out.bankAccountId = null;
  if (need('allowPublicRegistration')) out.allowPublicRegistration = v.validateBoolean(data.allowPublicRegistration ?? false, 'allowPublicRegistration');
  if (need('categories')) out.categories = parseCategories(data.categories);
  if (need('featured')) out.featured = v.validateBoolean(data.featured ?? false, 'featured');

  const start = (out.startDate || existing.startDate) && toMillis(out.startDate || existing.startDate);
  const end = (out.endDate || existing.endDate) && toMillis(out.endDate || existing.endDate);
  if (start && end) {
    if (end <= start) throw new v.ValidationError('The voting deadline must be after the start date.', 'endDate');
    if (end - start > MAX_DURATION_MS) throw new v.ValidationError('Voting can last at most one year.', 'endDate');
  }
  const min = out.minVoteQuantity ?? existing.minVoteQuantity;
  const max = out.maxVoteQuantity ?? existing.maxVoteQuantity;
  if (min && max && min > max) throw new v.ValidationError('Minimum votes cannot exceed maximum votes.', 'minVoteQuantity');
  return out;
}

const slugKey = (slug) => `competitionSlug:${slug}`;
const actorOf = (ctx) => ({ uid: ctx.uid, email: ctx.email, role: ctx.role });

async function assertBankAccountUsable(db, tx, bankAccountId) {
  if (!bankAccountId) return;
  const snap = await tx.get(db.collection(COLLECTIONS.BANK_ACCOUNTS).doc(bankAccountId));
  if (!snap.exists) throw fail.invalid('Selected bank account does not exist.', { field: 'bankAccountId' });
  if (snap.get('status') !== 'ACTIVE') throw fail.invalid('Selected bank account is inactive.', { field: 'bankAccountId' });
}

async function resolveImages(storage, competitionId, data) {
  const out = {};
  for (const kind of ['logo', 'banner']) {
    const key = `${kind}Path`;
    if (data[key] === undefined) continue;
    if (data[key] === null || data[key] === '') { out[`${kind}Path`] = null; out[`${kind}Url`] = null; continue; }
    const f = await validateUploadedFile(storage, data[key], `competitions/${competitionId}/branding/`, { field: kind, maxBytes: 5 * 1024 * 1024 });
    out[`${kind}Path`] = f.path;
    out[`${kind}Url`] = f.url;
  }
  return out;
}

/** Create a DRAFT competition. `data.competitionId` may be pre-generated by the client (for image uploads). */
async function createCompetition({ db, storage, FieldValue }, ctx, data, meta) {
  const fields = parseCompetitionInput(data);
  if (fields.bankAccountId && !ctx.can('bank_accounts.manage')) throw fail.denied('Only Super Administrators can assign bank accounts.');
  const ref = data.competitionId
    ? db.collection(COLLECTIONS.COMPETITIONS).doc(v.validateId(data.competitionId, 'competitionId'))
    : db.collection(COLLECTIONS.COMPETITIONS).doc();
  const images = await resolveImages(storage, ref.id, data);

  await db.runTransaction(async (tx) => {
    const lockRef = db.collection(COLLECTIONS.UNIQUE_KEYS).doc(slugKey(fields.slug));
    const [existing, lock] = await Promise.all([tx.get(ref), tx.get(lockRef)]);
    if (existing.exists) throw fail.exists('A competition with this ID already exists.');
    if (lock.exists) throw fail.exists('Another competition already uses this URL. Choose a different title or URL.', { field: 'slug' });
    await assertBankAccountUsable(db, tx, fields.bankAccountId);
    const doc = {
      competitionId: ref.id,
      ...fields,
      logoUrl: null, logoPath: null, bannerUrl: null, bannerPath: null,
      ...images,
      currency: 'NGN',
      status: S.DRAFT,
      isPublic: false,
      resultsPublished: false,
      contestantCount: 0,
      createdBy: ctx.uid,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      publishedAt: null,
    };
    tx.create(ref, doc);
    tx.create(lockRef, { ownerType: 'competition', ownerId: ref.id, createdAt: FieldValue.serverTimestamp() });
    writeAudit(db, tx, buildAuditEntry({
      action: 'competition.create', actor: actorOf(ctx), targetType: 'competition', targetId: ref.id,
      competitionId: ref.id, summary: `Created competition “${fields.title}”`, before: null, after: doc, meta,
    }, FieldValue));
  });
  return ref.id;
}

async function updateCompetition({ db, storage, FieldValue }, ctx, competitionId, data, meta) {
  const ref = db.collection(COLLECTIONS.COMPETITIONS).doc(competitionId);
  const pre = await ref.get();
  if (!pre.exists) throw fail.notFound('Competition not found.');
  const fields = parseCompetitionInput(data, { partial: true, existing: pre.data() });
  if (fields.bankAccountId !== undefined && fields.bankAccountId !== pre.get('bankAccountId') && !ctx.can('bank_accounts.manage')) {
    throw fail.denied('Only Super Administrators can assign bank accounts.');
  }
  const images = await resolveImages(storage, competitionId, data);
  if (!Object.keys(fields).length && !Object.keys(images).length) throw fail.invalid('No changes supplied.');

  const replaced = [];
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const before = snap.data();
    if ([S.COMPLETED, S.ARCHIVED].includes(before.status)) throw fail.precondition('Completed or archived competitions cannot be edited.');
    const phase = votingPhase(before);
    // Money and quantity rules cannot change under voters' feet once voting has opened.
    if (['OPEN', 'CLOSED'].includes(phase)) {
      for (const k of ['pricePerVoteMinor', 'minVoteQuantity', 'maxVoteQuantity', 'startDate']) {
        if (fields[k] !== undefined && toMillis(fields[k]) !== toMillis(before[k]) && fields[k] !== before[k]) {
          throw fail.precondition(`${k} cannot be changed after voting has started.`, { field: k });
        }
      }
    }
    if (fields.endDate && before.status !== S.DRAFT && toMillis(fields.endDate) <= Date.now() && toMillis(before.endDate) > Date.now()) {
      throw fail.precondition('Use “Close voting” to end voting now.', { field: 'endDate' });
    }
    let lockRef = null;
    if (fields.slug && fields.slug !== before.slug) {
      lockRef = db.collection(COLLECTIONS.UNIQUE_KEYS).doc(slugKey(fields.slug));
      if ((await tx.get(lockRef)).exists) throw fail.exists('Another competition already uses this URL.', { field: 'slug' });
    }
    if (fields.bankAccountId) await assertBankAccountUsable(db, tx, fields.bankAccountId);
    for (const kind of ['logo', 'banner']) {
      if (images[`${kind}Path`] !== undefined && before[`${kind}Path`] && before[`${kind}Path`] !== images[`${kind}Path`]) replaced.push(before[`${kind}Path`]);
    }
    const update = { ...fields, ...images, updatedAt: FieldValue.serverTimestamp() };
    tx.update(ref, update);
    if (lockRef) {
      tx.create(lockRef, { ownerType: 'competition', ownerId: competitionId, createdAt: FieldValue.serverTimestamp() });
      tx.delete(db.collection(COLLECTIONS.UNIQUE_KEYS).doc(slugKey(before.slug)));
    }
    writeAudit(db, tx, buildAuditEntry({
      action: 'competition.update', actor: actorOf(ctx), targetType: 'competition', targetId: competitionId,
      competitionId, summary: `Updated competition “${fields.title || before.title}”`, before, after: { ...before, ...update }, meta,
    }, FieldValue));
  });
  await Promise.all(replaced.map((p) => deleteQuietly(storage, p)));
  if (['title', 'slug', 'resultVisibility'].some((k) => fields[k] !== undefined)) {
    await refreshCompetitionProjections(db, FieldValue, competitionId);
  }
}

async function countSubmissions(db, competitionId, statuses = null) {
  let q = db.collection(COLLECTIONS.VOTING_SUBMISSIONS).where('competitionId', '==', competitionId);
  if (statuses) q = q.where('status', 'in', statuses);
  return (await q.count().get()).data().count;
}

/** Permission required per lifecycle action. */
const ACTION_PERMISSION = {
  publish: 'competitions.publish', unpublish: 'competitions.publish', activate: 'competitions.publish',
  close: 'competitions.close', complete: 'competitions.close', archive: 'competitions.archive',
};

/**
 * Apply a lifecycle action. Returns { status, warnings[] }.
 * `bankAccountResolvable(competition)` reports whether voters could be shown a bank account.
 */
async function changeCompetitionStatus({ db, FieldValue }, ctx, competitionId, action, { meta, bankAccountResolvable } = {}) {
  if (!ACTION_PERMISSION[action]) throw fail.invalid('Unknown action.');
  ctx.assert(ACTION_PERMISSION[action], competitionId);
  const ref = db.collection(COLLECTIONS.COMPETITIONS).doc(competitionId);
  const pre = await ref.get();
  if (!pre.exists) throw fail.notFound('Competition not found.');
  const unresolved = ['unpublish', 'complete'].includes(action)
    ? await countSubmissions(db, competitionId, action === 'unpublish' ? null : [SUBMISSION_STATUS.PENDING, SUBMISSION_STATUS.FLAGGED])
    : 0;
  const warnings = [];

  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const c = snap.data();
    const now = Date.now();
    const start = toMillis(c.startDate);
    const end = toMillis(c.endDate);
    const update = { updatedAt: FieldValue.serverTimestamp() };
    switch (action) {
      case 'publish':
        if (c.status !== S.DRAFT) throw fail.precondition('Only draft competitions can be published.');
        if (end <= now) throw fail.precondition('The voting deadline has passed. Move the deadline before publishing.');
        Object.assign(update, { status: now < start ? S.SCHEDULED : S.ACTIVE, isPublic: true, publishedAt: FieldValue.serverTimestamp() });
        break;
      case 'unpublish':
        if (![S.SCHEDULED, S.ACTIVE].includes(c.status)) throw fail.precondition('Only scheduled or active competitions can be unpublished.');
        if (unresolved > 0) throw fail.precondition('Voters have already submitted payments for this competition. Close voting instead of unpublishing.');
        Object.assign(update, { status: S.DRAFT, isPublic: false });
        break;
      case 'activate':
        if (c.status !== S.SCHEDULED) throw fail.precondition('Only scheduled competitions can be opened early.');
        if (end <= now) throw fail.precondition('The voting deadline has passed.');
        Object.assign(update, { status: S.ACTIVE, startDate: new Date(Math.min(start, now)) });
        break;
      case 'close':
        if (![S.SCHEDULED, S.ACTIVE].includes(c.status)) throw fail.precondition('Voting is not open for this competition.');
        Object.assign(update, { status: S.CLOSED, endDate: new Date(Math.min(end, now)) });
        if (start > now) update.startDate = new Date(now - 1000);
        break;
      case 'complete':
        if (c.status !== S.CLOSED && !([S.SCHEDULED, S.ACTIVE].includes(c.status) && end <= now)) {
          throw fail.precondition('Close voting before completing the competition.');
        }
        if (unresolved > 0) throw fail.precondition(`${unresolved} payment submission(s) are still pending or flagged. Resolve them first.`);
        Object.assign(update, { status: S.COMPLETED });
        break;
      case 'archive':
        if (![S.DRAFT, S.COMPLETED].includes(c.status)) throw fail.precondition('Only draft or completed competitions can be archived.');
        Object.assign(update, { status: S.ARCHIVED, isPublic: false });
        break;
      default:
        throw fail.invalid('Unknown action.');
    }
    tx.update(ref, update);
    writeAudit(db, tx, buildAuditEntry({
      action: `competition.${action}`, actor: actorOf(ctx), targetType: 'competition', targetId: competitionId, competitionId,
      summary: `${action[0].toUpperCase()}${action.slice(1)} competition “${c.title}”`,
      before: { status: c.status, isPublic: c.isPublic }, after: { status: update.status, isPublic: update.isPublic ?? c.isPublic }, meta,
    }, FieldValue));
    return { ...c, ...update };
  });

  if (action === 'publish' && bankAccountResolvable && !(await bankAccountResolvable(result))) {
    warnings.push('No active bank account is configured for this competition, so voters cannot submit payments yet.');
  }
  if (['publish', 'unpublish', 'archive'].includes(action)) await refreshCompetitionProjections(db, FieldValue, competitionId);
  return { status: result.status, warnings };
}

/** Hard-delete a DRAFT competition that has no contestants and no submissions. */
async function deleteCompetition({ db, storage, FieldValue }, ctx, competitionId, meta) {
  const ref = db.collection(COLLECTIONS.COMPETITIONS).doc(competitionId);
  const contestants = (await db.collection(COLLECTIONS.CONTESTANTS).where('competitionId', '==', competitionId).limit(1).get()).size;
  const submissions = await countSubmissions(db, competitionId);
  const paths = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw fail.notFound('Competition not found.');
    const c = snap.data();
    if (c.status !== S.DRAFT) throw fail.precondition('Only draft competitions can be deleted. Archive it instead.');
    if (contestants || submissions) throw fail.precondition('This competition has contestants or submissions. Archive it instead.');
    tx.delete(ref);
    tx.delete(db.collection(COLLECTIONS.UNIQUE_KEYS).doc(slugKey(c.slug)));
    writeAudit(db, tx, buildAuditEntry({
      action: 'competition.delete', actor: actorOf(ctx), targetType: 'competition', targetId: competitionId, competitionId,
      summary: `Deleted draft competition “${c.title}”`, before: c, after: null, meta,
    }, FieldValue));
    return [c.logoPath, c.bannerPath];
  });
  await Promise.all(paths.map((p) => deleteQuietly(storage, p)));
}

/** Scheduled sweep: move published competitions to ACTIVE/CLOSED by server time. */
async function syncLifecycle({ db, FieldValue }, now = Date.now()) {
  const { nextLifecycleStatus } = require('./time');
  const snap = await db.collection(COLLECTIONS.COMPETITIONS).where('status', 'in', [S.SCHEDULED, S.ACTIVE]).get();
  let changed = 0;
  for (const d of snap.docs) {
    const next = nextLifecycleStatus(d.data(), now);
    if (!next) continue;
    await db.runTransaction(async (tx) => {
      const fresh = await tx.get(d.ref);
      if (nextLifecycleStatus(fresh.data(), now) !== next) return;
      tx.update(d.ref, { status: next, updatedAt: FieldValue.serverTimestamp() });
      writeAudit(db, tx, buildAuditEntry({
        action: `competition.auto_${next.toLowerCase()}`, actor: null, targetType: 'competition', targetId: d.id, competitionId: d.id,
        summary: `“${fresh.get('title')}” is now ${next.toLowerCase()} (scheduled)`,
        before: { status: fresh.get('status') }, after: { status: next },
      }, FieldValue));
    });
    changed += 1;
  }
  return changed;
}

module.exports = {
  EDITABLE_FIELDS, parseCompetitionInput, createCompetition, updateCompetition, changeCompetitionStatus,
  deleteCompetition, syncLifecycle, ACTION_PERMISSION,
};
