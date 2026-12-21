'use strict';
/**
 * Administrator lifecycle: create/promote, update role & scope, suspend/reactivate, claims sync.
 * Dependencies are injected ({db, auth, FieldValue}) so the same logic serves Cloud Functions and the
 * operator bootstrap script.
 *
 * Consistency model: Firebase Auth and Firestore cannot share a transaction. The admin document is the
 * authorisation source of truth and is written in a Firestore transaction together with its audit entry.
 * Auth-side effects (user creation, disable, claims) are applied around it with compensation on failure;
 * claims are only a UI hint and are re-synchronised by adminGetSelf if they drift.
 */
const { COLLECTIONS, ADMIN_STATUS } = require('./schema');
const {
  ROLES, computePermissions, normaliseExtraPermissions, computeMfaRequired, ROLE_LABELS,
} = require('./roles');
const { buildAuditEntry, writeAudit } = require('./audit');
const { getGlobalSettings } = require('./settings');
const { fail } = require('./errors');

const ADMIN_DOC_FIELDS = [
  'uid', 'email', 'displayName', 'role', 'extraPermissions', 'permissions', 'competitionIds',
  'allCompetitions', 'status', 'mfaRequired', 'createdBy', 'createdAt', 'updatedAt', 'lastLoginAt',
];

/** Derive every computed field of an admin document from its inputs. */
function deriveAdminFields({ role, extraPermissions, competitionIds, mfaRequiredRoles }) {
  const extras = normaliseExtraPermissions(role, extraPermissions);
  const isSuper = role === ROLES.SUPER_ADMIN;
  return {
    role,
    extraPermissions: extras,
    permissions: computePermissions(role, extras),
    competitionIds: isSuper ? [] : [...new Set(competitionIds || [])],
    allCompetitions: isSuper,
    mfaRequired: computeMfaRequired(role, mfaRequiredRoles),
  };
}

function claimsFor(adminDoc) {
  if (!adminDoc || adminDoc.status !== ADMIN_STATUS.ACTIVE) return null;
  return { role: adminDoc.role, va_admin: true };
}

async function syncClaims(auth, uid, adminDoc) {
  await auth.setCustomUserClaims(uid, claimsFor(adminDoc));
}

/** Public (to the admin UI) representation; strips nothing sensitive because nothing sensitive is stored. */
function toAdminView(uid, data) {
  const out = { uid };
  for (const f of ADMIN_DOC_FIELDS) {
    if (f === 'uid') continue;
    const v = data[f];
    out[f] = v && typeof v.toDate === 'function' ? v.toDate().toISOString() : (v ?? null);
  }
  out.roleLabel = ROLE_LABELS[data.role] || data.role;
  return out;
}

async function activeSuperAdminCount(db, tx) {
  const q = db.collection(COLLECTIONS.ADMINS)
    .where('role', '==', ROLES.SUPER_ADMIN)
    .where('status', '==', ADMIN_STATUS.ACTIVE);
  const snap = tx ? await tx.get(q) : await q.get();
  return snap.size;
}

/** Verify that every assigned competition exists. */
async function assertCompetitionsExist(db, tx, competitionIds) {
  if (!competitionIds.length) return;
  const refs = competitionIds.map((id) => db.collection(COLLECTIONS.COMPETITIONS).doc(id));
  const snaps = await tx.getAll(...refs);
  const missing = snaps.filter((s) => !s.exists).map((s) => s.id);
  if (missing.length) throw fail.invalid(`Unknown competition(s): ${missing.join(', ')}`);
}

async function passwordSetupLink(auth, email, continueUrl) {
  const settings = continueUrl ? { url: continueUrl, handleCodeInApp: false } : undefined;
  return auth.generatePasswordResetLink(email, settings);
}

/**
 * Create a new administrator, or promote an existing Auth user that is not yet an admin.
 * @returns {{admin: object, setupLink: string|null, createdAuthUser: boolean}}
 */
async function createAdmin({ db, auth, FieldValue }, { actor, input, meta = {}, continueUrl = '', password = null }) {
  const { email, displayName, role } = input;
  const competitionIds = input.competitionIds || [];

  let userRecord = null;
  let createdAuthUser = false;
  try {
    userRecord = await auth.getUserByEmail(email);
  } catch (e) {
    if (e.code !== 'auth/user-not-found') throw e;
  }

  if (userRecord) {
    const existing = await db.collection(COLLECTIONS.ADMINS).doc(userRecord.uid).get();
    if (existing.exists) throw fail.exists('An administrator with this email already exists.');
    const isAnonymousOrOther = userRecord.providerData.length > 0 && !userRecord.providerData.some((p) => p.providerId === 'password');
    if (isAnonymousOrOther) throw fail.precondition('This email belongs to an account that does not use email/password sign-in.');
  } else {
    userRecord = await auth.createUser({
      email,
      displayName,
      emailVerified: false,
      disabled: false,
      ...(password ? { password } : {}),
    });
    createdAuthUser = true;
  }

  const uid = userRecord.uid;
  let adminDoc;
  try {
    adminDoc = await db.runTransaction(async (tx) => {
      const ref = db.collection(COLLECTIONS.ADMINS).doc(uid);
      const [snap, settings] = await Promise.all([tx.get(ref), getGlobalSettings(db, tx)]);
      if (snap.exists) throw fail.exists('An administrator with this email already exists.');
      await assertCompetitionsExist(db, tx, role === ROLES.SUPER_ADMIN ? [] : competitionIds);

      const doc = {
        uid,
        email,
        displayName,
        ...deriveAdminFields({
          role, extraPermissions: input.extraPermissions, competitionIds,
          mfaRequiredRoles: settings.security.mfaRequiredRoles,
        }),
        status: ADMIN_STATUS.ACTIVE,
        createdBy: actor ? actor.uid : 'bootstrap',
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        lastLoginAt: null,
      };
      tx.create(ref, doc);
      writeAudit(db, tx, buildAuditEntry({
        action: actor ? 'admin.create' : 'admin.bootstrap',
        actor,
        targetType: 'admin',
        targetId: uid,
        summary: `${actor ? 'Created' : 'Bootstrapped'} ${ROLE_LABELS[role]} ${email}${createdAuthUser ? '' : ' (existing account promoted)'}`,
        before: null,
        after: doc,
        meta,
      }, FieldValue));
      return doc;
    });
  } catch (e) {
    if (createdAuthUser) {
      await auth.deleteUser(uid).catch(() => {}); // compensate: never leave an orphan login
    }
    throw e;
  }

  await syncClaims(auth, uid, adminDoc);
  const setupLink = password ? null : await passwordSetupLink(auth, email, continueUrl);
  const fresh = await db.collection(COLLECTIONS.ADMINS).doc(uid).get();
  return { admin: toAdminView(uid, fresh.data()), setupLink, createdAuthUser };
}

/**
 * Update display name, role, scope and extra permissions.
 * Guards: no self-modification; the last active super admin cannot be demoted.
 */
async function updateAdmin({ db, auth, FieldValue }, { actor, uid, changes, meta = {} }) {
  if (actor && actor.uid === uid) throw fail.denied('You cannot change your own administrator role or permissions.');

  const result = await db.runTransaction(async (tx) => {
    const ref = db.collection(COLLECTIONS.ADMINS).doc(uid);
    const [snap, settings] = await Promise.all([tx.get(ref), getGlobalSettings(db, tx)]);
    if (!snap.exists) throw fail.notFound('Administrator not found.');
    const before = snap.data();

    const role = changes.role ?? before.role;
    const competitionIds = changes.competitionIds ?? before.competitionIds ?? [];
    const extraPermissions = changes.extraPermissions ?? before.extraPermissions ?? [];

    if (before.role === ROLES.SUPER_ADMIN && role !== ROLES.SUPER_ADMIN && before.status === ADMIN_STATUS.ACTIVE) {
      if ((await activeSuperAdminCount(db, tx)) <= 1) {
        throw fail.precondition('The last active Super Administrator cannot be demoted.');
      }
    }
    if (changes.competitionIds) await assertCompetitionsExist(db, tx, role === ROLES.SUPER_ADMIN ? [] : competitionIds);

    const after = {
      ...before,
      displayName: changes.displayName ?? before.displayName,
      ...deriveAdminFields({ role, extraPermissions, competitionIds, mfaRequiredRoles: settings.security.mfaRequiredRoles }),
    };
    const update = {
      displayName: after.displayName,
      role: after.role,
      extraPermissions: after.extraPermissions,
      permissions: after.permissions,
      competitionIds: after.competitionIds,
      allCompetitions: after.allCompetitions,
      mfaRequired: after.mfaRequired,
      updatedAt: FieldValue.serverTimestamp(),
    };
    tx.update(ref, update);
    writeAudit(db, tx, buildAuditEntry({
      action: 'admin.update', actor, targetType: 'admin', targetId: uid,
      summary: `Updated administrator ${before.email}`, before, after, meta,
    }, FieldValue));
    return { before, after };
  });

  if (result.after.displayName !== result.before.displayName) {
    await auth.updateUser(uid, { displayName: result.after.displayName }).catch(() => {});
  }
  await syncClaims(auth, uid, result.after);
  // A role change must not leave a stale, more-privileged token alive for up to an hour in the UI.
  if (result.after.role !== result.before.role) await auth.revokeRefreshTokens(uid);
  const fresh = await db.collection(COLLECTIONS.ADMINS).doc(uid).get();
  return toAdminView(uid, fresh.data());
}

/** Suspend or reactivate an administrator. */
async function setAdminStatus({ db, auth, FieldValue }, { actor, uid, status, reason, meta = {} }) {
  if (actor && actor.uid === uid) throw fail.denied('You cannot change your own account status.');

  const after = await db.runTransaction(async (tx) => {
    const ref = db.collection(COLLECTIONS.ADMINS).doc(uid);
    const snap = await tx.get(ref);
    if (!snap.exists) throw fail.notFound('Administrator not found.');
    const before = snap.data();
    if (before.status === status) throw fail.precondition(`Administrator is already ${status.toLowerCase()}.`);
    if (status === ADMIN_STATUS.SUSPENDED && before.role === ROLES.SUPER_ADMIN) {
      if ((await activeSuperAdminCount(db, tx)) <= 1) {
        throw fail.precondition('The last active Super Administrator cannot be suspended.');
      }
    }
    const next = { ...before, status };
    tx.update(ref, { status, updatedAt: FieldValue.serverTimestamp() });
    writeAudit(db, tx, buildAuditEntry({
      action: status === ADMIN_STATUS.SUSPENDED ? 'admin.suspend' : 'admin.reactivate',
      actor, targetType: 'admin', targetId: uid,
      summary: `${status === ADMIN_STATUS.SUSPENDED ? 'Suspended' : 'Reactivated'} ${before.email}: ${reason}`,
      before: { status: before.status }, after: { status }, meta,
    }, FieldValue));
    return next;
  });

  if (status === ADMIN_STATUS.SUSPENDED) {
    await auth.updateUser(uid, { disabled: true });
    await auth.revokeRefreshTokens(uid);
  } else {
    await auth.updateUser(uid, { disabled: false });
  }
  await syncClaims(auth, uid, after);
  const fresh = await db.collection(COLLECTIONS.ADMINS).doc(uid).get();
  return toAdminView(uid, fresh.data());
}

/** Recompute mfaRequired for every admin after the MFA policy changes (batched, bounded). */
async function recomputeMfaRequirement({ db, FieldValue }, mfaRequiredRoles) {
  const snap = await db.collection(COLLECTIONS.ADMINS).get();
  let batch = db.batch();
  let n = 0;
  let changed = 0;
  for (const d of snap.docs) {
    const required = computeMfaRequired(d.get('role'), mfaRequiredRoles);
    if (d.get('mfaRequired') !== required) {
      batch.update(d.ref, { mfaRequired: required, updatedAt: FieldValue.serverTimestamp() });
      changed += 1;
      n += 1;
      if (n === 450) { await batch.commit(); batch = db.batch(); n = 0; }
    }
  }
  if (n > 0) await batch.commit();
  return changed;
}

module.exports = {
  deriveAdminFields,
  claimsFor,
  syncClaims,
  toAdminView,
  activeSuperAdminCount,
  passwordSetupLink,
  createAdmin,
  updateAdmin,
  setAdminStatus,
  recomputeMfaRequirement,
};
