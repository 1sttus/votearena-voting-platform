'use strict';
/**
 * Contestant management. Contestant numbers and URL slugs are unique within a competition, enforced with
 * transactional lock documents; the same person may enter several competitions as separate records.
 * Contestants with votes or payment submissions are archived, never deleted.
 */
const { COLLECTIONS, CONTESTANT_STATUS: CS, COMPETITION_STATUS: S } = require('./schema');
const v = require('./validation');
const { buildAuditEntry, writeAudit } = require('./audit');
const { refreshContestantProjection } = require('./projection');
const { validateUploadedFile, deleteQuietly } = require('./storageAssets');
const { fail } = require('./errors');

const SOCIAL_KEYS = ['instagram', 'facebook', 'x', 'tiktok', 'youtube', 'website'];
const numberKey = (cid, n) => `contestantNumber:${cid}:${n}`;
const slugKey = (cid, slug) => `contestantSlug:${cid}:${slug}`;
const actorOf = (ctx) => ({ uid: ctx.uid, email: ctx.email, role: ctx.role });

function parseSocialLinks(value) {
  if (value === undefined || value === null) return {};
  v.requireObject(value, 'socialLinks');
  const out = {};
  for (const k of SOCIAL_KEYS) {
    const raw = value[k];
    if (raw === undefined || raw === null || raw === '') continue;
    const s = v.cleanString(raw, `socialLinks.${k}`, { max: 200 });
    let url;
    try { url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`); } catch { throw new v.ValidationError(`${k} link is not a valid URL.`, `socialLinks.${k}`); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new v.ValidationError(`${k} link must be http(s).`, `socialLinks.${k}`);
    out[k] = url.toString();
  }
  return out;
}

function parseContestantInput(data, { partial = false } = {}) {
  v.requireObject(data);
  const need = (k) => !partial || data[k] !== undefined;
  const out = {};
  if (need('fullName')) out.fullName = v.cleanString(data.fullName, 'fullName', { min: 2, max: 100 });
  if (need('contestantNumber')) out.contestantNumber = v.validateInt(data.contestantNumber, 'contestantNumber', { min: 1, max: 99999 });
  if (need('biography')) out.biography = v.cleanString(data.biography ?? '', 'biography', { max: 3000, optional: true });
  if (need('category')) out.category = v.cleanString(data.category ?? '', 'category', { max: 40, optional: true });
  if (need('socialLinks')) out.socialLinks = parseSocialLinks(data.socialLinks);
  if (need('featured')) out.featured = v.validateBoolean(data.featured ?? false, 'featured');
  if (out.fullName) out.fullNameLower = out.fullName.toLowerCase();
  return out;
}

function assertCategory(competition, category) {
  const cats = competition.categories || [];
  if (category && cats.length && !cats.includes(category)) {
    throw fail.invalid(`Category must be one of: ${cats.join(', ')}.`, { field: 'category' });
  }
}

/** Find a free slug for a name within a competition (inside a transaction). */
async function allocateSlug(db, tx, competitionId, fullName, excludeContestantId = null) {
  const base = v.slugify(fullName, 60) || 'contestant';
  for (let i = 1; i <= 50; i += 1) {
    const slug = i === 1 ? base : `${base}-${i}`;
    const lock = await tx.get(db.collection(COLLECTIONS.UNIQUE_KEYS).doc(slugKey(competitionId, slug)));
    if (!lock.exists || lock.get('ownerId') === excludeContestantId) return slug;
  }
  throw fail.precondition('Could not allocate a URL for this contestant name.');
}

async function resolvePhoto(storage, competitionId, contestantId, photoPath) {
  if (photoPath === undefined) return {};
  if (photoPath === null || photoPath === '') return { photoPath: null, photoUrl: null };
  const f = await validateUploadedFile(storage, photoPath, `contestants/${competitionId}/${contestantId}/`, { field: 'photo' });
  return { photoPath: f.path, photoUrl: f.url };
}

function assertCompetitionEditable(competition) {
  if ([S.COMPLETED, S.ARCHIVED].includes(competition.status)) throw fail.precondition('Contestants of completed or archived competitions cannot be changed.');
}

async function createContestant({ db, storage, FieldValue }, ctx, data, meta) {
  const competitionId = v.validateId(data.competitionId, 'competitionId');
  ctx.assert('contestants.manage', competitionId);
  const fields = parseContestantInput(data);
  const ref = data.contestantId
    ? db.collection(COLLECTIONS.CONTESTANTS).doc(v.validateId(data.contestantId, 'contestantId'))
    : db.collection(COLLECTIONS.CONTESTANTS).doc();
  const photo = await resolvePhoto(storage, competitionId, ref.id, data.photoPath);

  await db.runTransaction(async (tx) => {
    const compRef = db.collection(COLLECTIONS.COMPETITIONS).doc(competitionId);
    const numRef = db.collection(COLLECTIONS.UNIQUE_KEYS).doc(numberKey(competitionId, fields.contestantNumber));
    const [comp, existing, numLock] = await Promise.all([tx.get(compRef), tx.get(ref), tx.get(numRef)]);
    if (!comp.exists) throw fail.notFound('Competition not found.');
    assertCompetitionEditable(comp.data());
    assertCategory(comp.data(), fields.category);
    if (existing.exists) throw fail.exists('A contestant with this ID already exists.');
    if (numLock.exists) throw fail.exists(`Contestant number ${fields.contestantNumber} is already taken in this competition.`, { field: 'contestantNumber' });
    const slug = await allocateSlug(db, tx, competitionId, fields.fullName);
    const doc = {
      contestantId: ref.id, competitionId, ...fields, slug, photoPath: null, photoUrl: null, ...photo,
      status: CS.ACTIVE, approvedVoteTotal: 0,
      createdBy: ctx.uid, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    };
    tx.create(ref, doc);
    tx.create(numRef, { ownerType: 'contestant', ownerId: ref.id, createdAt: FieldValue.serverTimestamp() });
    tx.create(db.collection(COLLECTIONS.UNIQUE_KEYS).doc(slugKey(competitionId, slug)), { ownerType: 'contestant', ownerId: ref.id, createdAt: FieldValue.serverTimestamp() });
    tx.update(compRef, { contestantCount: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
    writeAudit(db, tx, buildAuditEntry({
      action: 'contestant.create', actor: actorOf(ctx), targetType: 'contestant', targetId: ref.id, competitionId,
      summary: `Added contestant #${fields.contestantNumber} ${fields.fullName}`, before: null, after: doc, meta,
    }, FieldValue));
  });
  await refreshContestantProjection(db, FieldValue, ref.id);
  return ref.id;
}

async function loadForWrite(db, ctx, contestantId) {
  const snap = await db.collection(COLLECTIONS.CONTESTANTS).doc(contestantId).get();
  if (!snap.exists) throw fail.notFound('Contestant not found.');
  ctx.assert('contestants.manage', snap.get('competitionId'));
  return snap;
}

async function updateContestant({ db, storage, FieldValue }, ctx, contestantId, data, meta) {
  const pre = await loadForWrite(db, ctx, contestantId);
  const competitionId = pre.get('competitionId');
  const fields = parseContestantInput(data, { partial: true });
  const photo = await resolvePhoto(storage, competitionId, contestantId, data.photoPath);
  if (!Object.keys(fields).length && !Object.keys(photo).length) throw fail.invalid('No changes supplied.');
  let replacedPhoto = null;

  await db.runTransaction(async (tx) => {
    const ref = db.collection(COLLECTIONS.CONTESTANTS).doc(contestantId);
    const compRef = db.collection(COLLECTIONS.COMPETITIONS).doc(competitionId);
    const [snap, comp] = await Promise.all([tx.get(ref), tx.get(compRef)]);
    const before = snap.data();
    assertCompetitionEditable(comp.data());
    if (fields.category !== undefined) assertCategory(comp.data(), fields.category);
    if (before.status === CS.ARCHIVED) throw fail.precondition('Restore the contestant before editing.');
    const writes = [];
    if (fields.contestantNumber !== undefined && fields.contestantNumber !== before.contestantNumber) {
      const newLock = db.collection(COLLECTIONS.UNIQUE_KEYS).doc(numberKey(competitionId, fields.contestantNumber));
      if ((await tx.get(newLock)).exists) throw fail.exists(`Contestant number ${fields.contestantNumber} is already taken in this competition.`, { field: 'contestantNumber' });
      writes.push(() => {
        tx.create(newLock, { ownerType: 'contestant', ownerId: contestantId, createdAt: FieldValue.serverTimestamp() });
        tx.delete(db.collection(COLLECTIONS.UNIQUE_KEYS).doc(numberKey(competitionId, before.contestantNumber)));
      });
    }
    if (fields.fullName && fields.fullName !== before.fullName) {
      const slug = await allocateSlug(db, tx, competitionId, fields.fullName, contestantId);
      if (slug !== before.slug) {
        fields.slug = slug;
        writes.push(() => {
          tx.set(db.collection(COLLECTIONS.UNIQUE_KEYS).doc(slugKey(competitionId, slug)), { ownerType: 'contestant', ownerId: contestantId, createdAt: FieldValue.serverTimestamp() });
          tx.delete(db.collection(COLLECTIONS.UNIQUE_KEYS).doc(slugKey(competitionId, before.slug)));
        });
      }
    }
    if (photo.photoPath !== undefined && before.photoPath && before.photoPath !== photo.photoPath) replacedPhoto = before.photoPath;
    const update = { ...fields, ...photo, updatedAt: FieldValue.serverTimestamp() };
    writes.forEach((w) => w());
    tx.update(ref, update);
    writeAudit(db, tx, buildAuditEntry({
      action: 'contestant.update', actor: actorOf(ctx), targetType: 'contestant', targetId: contestantId, competitionId,
      summary: `Updated contestant #${update.contestantNumber ?? before.contestantNumber} ${update.fullName ?? before.fullName}`,
      before, after: { ...before, ...update }, meta,
    }, FieldValue));
  });
  await deleteQuietly(storage, replacedPhoto);
  await refreshContestantProjection(db, FieldValue, contestantId);
}

/** ACTIVE ⇄ INACTIVE, and ARCHIVED (restorable to INACTIVE). Keeps competition.contestantCount = ACTIVE contestants. */
async function setContestantStatus({ db, FieldValue }, ctx, contestantId, status, meta) {
  v.validateEnum(status, Object.values(CS), 'status');
  const pre = await loadForWrite(db, ctx, contestantId);
  const competitionId = pre.get('competitionId');
  await db.runTransaction(async (tx) => {
    const ref = db.collection(COLLECTIONS.CONTESTANTS).doc(contestantId);
    const compRef = db.collection(COLLECTIONS.COMPETITIONS).doc(competitionId);
    const [snap, comp] = await Promise.all([tx.get(ref), tx.get(compRef)]);
    assertCompetitionEditable(comp.data());
    const from = snap.get('status');
    if (from === status) throw fail.precondition(`Contestant is already ${status.toLowerCase()}.`);
    if (from === CS.ARCHIVED && status === CS.ACTIVE) throw fail.precondition('Restore an archived contestant as inactive first.');
    tx.update(ref, { status, updatedAt: FieldValue.serverTimestamp() });
    const delta = (status === CS.ACTIVE ? 1 : 0) - (from === CS.ACTIVE ? 1 : 0);
    if (delta) tx.update(compRef, { contestantCount: FieldValue.increment(delta), updatedAt: FieldValue.serverTimestamp() });
    writeAudit(db, tx, buildAuditEntry({
      action: `contestant.${status.toLowerCase()}`, actor: actorOf(ctx), targetType: 'contestant', targetId: contestantId, competitionId,
      summary: `${snap.get('fullName')} → ${status.toLowerCase()}`, before: { status: from }, after: { status }, meta,
    }, FieldValue));
  });
  await refreshContestantProjection(db, FieldValue, contestantId);
}

/** Permanently delete a contestant with no votes and no submissions (e.g. created by mistake). */
async function deleteContestant({ db, storage, FieldValue }, ctx, contestantId, meta) {
  const pre = await loadForWrite(db, ctx, contestantId);
  const competitionId = pre.get('competitionId');
  const [subs, ledger] = await Promise.all([
    db.collection(COLLECTIONS.VOTING_SUBMISSIONS).where('contestantId', '==', contestantId).limit(1).get(),
    db.collection(COLLECTIONS.VOTE_RECORDS).where('contestantId', '==', contestantId).limit(1).get(),
  ]);
  const photoPath = await db.runTransaction(async (tx) => {
    const ref = db.collection(COLLECTIONS.CONTESTANTS).doc(contestantId);
    const compRef = db.collection(COLLECTIONS.COMPETITIONS).doc(competitionId);
    const [snap, comp] = await Promise.all([tx.get(ref), tx.get(compRef)]);
    const c = snap.data();
    assertCompetitionEditable(comp.data());
    if ((c.approvedVoteTotal || 0) !== 0 || !subs.empty || !ledger.empty) {
      throw fail.precondition('This contestant has votes or payment submissions and cannot be deleted. Archive them instead.');
    }
    tx.delete(ref);
    tx.delete(db.collection(COLLECTIONS.PUBLIC_CONTESTANTS).doc(contestantId));
    tx.delete(db.collection(COLLECTIONS.UNIQUE_KEYS).doc(numberKey(competitionId, c.contestantNumber)));
    tx.delete(db.collection(COLLECTIONS.UNIQUE_KEYS).doc(slugKey(competitionId, c.slug)));
    if (c.status === CS.ACTIVE) tx.update(compRef, { contestantCount: FieldValue.increment(-1), updatedAt: FieldValue.serverTimestamp() });
    writeAudit(db, tx, buildAuditEntry({
      action: 'contestant.delete', actor: actorOf(ctx), targetType: 'contestant', targetId: contestantId, competitionId,
      summary: `Deleted contestant #${c.contestantNumber} ${c.fullName}`, before: c, after: null, meta,
    }, FieldValue));
    return c.photoPath;
  });
  await deleteQuietly(storage, photoPath);
}

module.exports = {
  SOCIAL_KEYS, parseSocialLinks, parseContestantInput, createContestant, updateContestant, setContestantStatus, deleteContestant,
};
