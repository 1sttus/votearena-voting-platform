'use strict';
/**
 * VoteArena role & permission matrix — the single source of truth.
 * Effective permissions are computed here and stored on admins/{uid}.permissions,
 * where both Cloud Functions and Firestore/Storage rules read them.
 */

const ROLES = Object.freeze({
  SUPER_ADMIN: 'SUPER_ADMIN',
  VERIFICATION_ADMIN: 'VERIFICATION_ADMIN',
  COMPETITION_MANAGER: 'COMPETITION_MANAGER',
});

const PERMISSIONS = Object.freeze({
  COMPETITIONS_READ: 'competitions.read',
  COMPETITIONS_CREATE: 'competitions.create',
  COMPETITIONS_UPDATE: 'competitions.update',
  COMPETITIONS_PUBLISH: 'competitions.publish',
  COMPETITIONS_CLOSE: 'competitions.close',
  COMPETITIONS_ARCHIVE: 'competitions.archive',
  CONTESTANTS_READ: 'contestants.read',
  CONTESTANTS_MANAGE: 'contestants.manage',
  SUBMISSIONS_READ: 'submissions.read',
  PAYMENTS_VERIFY: 'payments.verify',
  VOTES_ADJUST: 'votes.adjust',
  REPORTS_COMPETITION: 'reports.competition',
  REPORTS_FINANCIAL: 'reports.financial',
  RESULTS_PUBLISH: 'results.publish',
  BANK_ACCOUNTS_READ: 'bank_accounts.read',
  BANK_ACCOUNTS_MANAGE: 'bank_accounts.manage',
  ADMINS_MANAGE: 'admins.manage',
  SETTINGS_MANAGE: 'settings.manage',
  AUDIT_READ: 'audit.read',
});

const ALL_PERMISSIONS = Object.freeze(Object.values(PERMISSIONS));

const P = PERMISSIONS;
const ROLE_DEFAULTS = Object.freeze({
  [ROLES.SUPER_ADMIN]: ALL_PERMISSIONS,
  [ROLES.VERIFICATION_ADMIN]: Object.freeze([
    P.COMPETITIONS_READ, P.CONTESTANTS_READ, P.SUBMISSIONS_READ, P.PAYMENTS_VERIFY,
  ]),
  [ROLES.COMPETITION_MANAGER]: Object.freeze([
    P.COMPETITIONS_READ, P.COMPETITIONS_UPDATE, P.CONTESTANTS_READ, P.CONTESTANTS_MANAGE,
    P.REPORTS_COMPETITION,
  ]),
});

/** Permissions a super admin may grant on top of a non-super role. Never platform-level powers. */
const GRANTABLE_PERMISSIONS = Object.freeze([
  P.CONTESTANTS_READ, P.CONTESTANTS_MANAGE, P.SUBMISSIONS_READ, P.PAYMENTS_VERIFY,
  P.REPORTS_COMPETITION, P.REPORTS_FINANCIAL,
]);

const ROLE_LABELS = Object.freeze({
  [ROLES.SUPER_ADMIN]: 'Super Administrator',
  [ROLES.VERIFICATION_ADMIN]: 'Verification Administrator',
  [ROLES.COMPETITION_MANAGER]: 'Competition Manager',
});

/** Firestore `in` queries accept at most 30 values; scoped admins query by competitionId `in`. */
const MAX_ASSIGNED_COMPETITIONS = 30;

function isValidRole(role) {
  return Object.prototype.hasOwnProperty.call(ROLE_DEFAULTS, role);
}

/**
 * Compute the effective permission list for a role plus extra grants.
 * Extra grants outside GRANTABLE_PERMISSIONS are dropped (never trusted).
 */
function computePermissions(role, extraPermissions = []) {
  if (!isValidRole(role)) throw new Error(`Unknown role: ${role}`);
  const set = new Set(ROLE_DEFAULTS[role]);
  if (role !== ROLES.SUPER_ADMIN) {
    for (const p of extraPermissions || []) {
      if (GRANTABLE_PERMISSIONS.includes(p)) set.add(p);
    }
  }
  // Stable order (matrix order) keeps documents diff-friendly.
  return ALL_PERMISSIONS.filter((p) => set.has(p));
}

/** Sanitise requested extras for a role: only grantable ones that the role doesn't already have. */
function normaliseExtraPermissions(role, extraPermissions = []) {
  if (role === ROLES.SUPER_ADMIN) return [];
  const defaults = new Set(ROLE_DEFAULTS[role]);
  return [...new Set(extraPermissions || [])]
    .filter((p) => GRANTABLE_PERMISSIONS.includes(p) && !defaults.has(p))
    .sort((a, b) => ALL_PERMISSIONS.indexOf(a) - ALL_PERMISSIONS.indexOf(b));
}

function computeMfaRequired(role, mfaRequiredRoles = []) {
  return Array.isArray(mfaRequiredRoles) && mfaRequiredRoles.includes(role);
}

/** Pure check on an admin document (as stored in Firestore). */
function adminHasPermission(adminDoc, permission, competitionId = null) {
  if (!adminDoc || adminDoc.status !== 'ACTIVE') return false;
  if (!Array.isArray(adminDoc.permissions) || !adminDoc.permissions.includes(permission)) return false;
  if (competitionId == null) return true;
  return adminInScope(adminDoc, competitionId);
}

function adminInScope(adminDoc, competitionId) {
  if (!adminDoc) return false;
  if (adminDoc.allCompetitions === true) return true;
  return Array.isArray(adminDoc.competitionIds) && adminDoc.competitionIds.includes(competitionId);
}

module.exports = {
  ROLES,
  PERMISSIONS,
  ALL_PERMISSIONS,
  ROLE_DEFAULTS,
  GRANTABLE_PERMISSIONS,
  ROLE_LABELS,
  MAX_ASSIGNED_COMPETITIONS,
  isValidRole,
  computePermissions,
  normaliseExtraPermissions,
  computeMfaRequired,
  adminHasPermission,
  adminInScope,
};
