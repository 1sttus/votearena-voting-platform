'use strict';
const { COLLECTIONS, ADMIN_STATUS } = require('./schema');
const { adminHasPermission, adminInScope } = require('./roles');
const { fail } = require('./errors');

function hasSecondFactor(token) {
  return Boolean(token && token.firebase && token.firebase.sign_in_second_factor);
}

/**
 * Authenticate and authorise an administrator for a callable request.
 * admins/{uid} is the source of truth; custom claims are never trusted for authorisation.
 *
 * @param {object} db Firestore
 * @param {object} request callable request
 * @param {object} [opts]
 * @param {string} [opts.permission] required permission
 * @param {string} [opts.competitionId] scope the permission to a competition
 * @param {boolean} [opts.allowWithoutMfa] skip the MFA requirement (profile/enrolment only)
 */
async function requireAdmin(db, request, opts = {}) {
  const authCtx = request.auth;
  if (!authCtx || !authCtx.uid) throw fail.unauthenticated();
  const token = authCtx.token || {};
  if (token.firebase && token.firebase.sign_in_provider === 'anonymous') throw fail.denied();

  const snap = await db.collection(COLLECTIONS.ADMINS).doc(authCtx.uid).get();
  if (!snap.exists) throw fail.denied('This account is not an administrator.');
  const admin = snap.data();
  if (admin.status !== ADMIN_STATUS.ACTIVE) throw fail.denied('This administrator account is suspended.');

  const mfaSatisfied = !admin.mfaRequired || hasSecondFactor(token);
  if (!mfaSatisfied && !opts.allowWithoutMfa) {
    throw fail.precondition('Multi-factor authentication is required for your role. Enrol a second factor and sign in again.', { reason: 'mfa-required' });
  }

  const ctx = {
    uid: authCtx.uid,
    email: admin.email || token.email || null,
    role: admin.role,
    admin,
    token,
    mfaSatisfied,
    can: (permission, competitionId = null) => adminHasPermission(admin, permission, competitionId),
    inScope: (competitionId) => adminInScope(admin, competitionId),
    assert(permission, competitionId = null) {
      if (!adminHasPermission(admin, permission, competitionId)) throw fail.denied();
    },
  };
  if (opts.permission) ctx.assert(opts.permission, opts.competitionId ?? null);
  return ctx;
}

module.exports = { requireAdmin, hasSecondFactor };
