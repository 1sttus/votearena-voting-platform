'use strict';
const { db, auth, FieldValue } = require('../lib/firebase');
const { adminCallable } = require('../lib/callable');
const { config } = require('../lib/config');
const { PERMISSIONS, ROLE_LABELS, GRANTABLE_PERMISSIONS, ROLE_DEFAULTS } = require('../lib/roles');
const { COLLECTIONS, ADMIN_STATUS } = require('../lib/schema');
const v = require('../lib/validation');
const adminService = require('../lib/adminService');
const { enforceRateLimit } = require('../lib/rateLimit');
const { buildAuditEntry, writeAudit } = require('../lib/audit');
const { fail } = require('../lib/errors');

const deps = { db, auth, FieldValue };
const actorOf = (ctx) => ({ uid: ctx.uid, email: ctx.email, role: ctx.role });

/**
 * Returns the caller's own admin profile. Exempt from MFA so the UI can direct the admin to enrolment.
 * Re-synchronises custom claims if they drifted from admins/{uid}.
 */
const adminGetSelf = adminCallable({ allowWithoutMfa: true, write: false }, async (data, ctx, meta) => {
  const recordLogin = data.recordLogin === true;
  let claimsRefreshed = false;
  const expectedRole = ctx.admin.role;
  if (ctx.token.role !== expectedRole || ctx.token.va_admin !== true) {
    await adminService.syncClaims(auth, ctx.uid, ctx.admin);
    claimsRefreshed = true;
  }
  if (recordLogin) {
    await enforceRateLimit(db, { action: 'admin-login', identifier: ctx.uid, limit: config.rateLimits.loginRecordsPerMinute });
    const batch = db.batch();
    batch.update(db.collection(COLLECTIONS.ADMINS).doc(ctx.uid), { lastLoginAt: FieldValue.serverTimestamp() });
    writeAudit(db, batch, buildAuditEntry({
      action: 'auth.login', actor: actorOf(ctx), targetType: 'admin', targetId: ctx.uid,
      summary: `Signed in${ctx.mfaSatisfied && ctx.admin.mfaRequired ? ' with MFA' : ''}`, meta,
    }, FieldValue));
    await batch.commit();
  }
  return {
    admin: adminService.toAdminView(ctx.uid, ctx.admin),
    mfaSatisfied: ctx.mfaSatisfied,
    claimsRefreshed,
    roleLabels: ROLE_LABELS,
    grantablePermissions: GRANTABLE_PERMISSIONS,
    roleDefaults: ROLE_DEFAULTS,
  };
});

const adminCreate = adminCallable({ permission: PERMISSIONS.ADMINS_MANAGE }, async (data, ctx, meta) => {
  const input = {
    email: v.validateEmail(data.email),
    displayName: v.cleanString(data.displayName, 'displayName', { min: 2, max: 80 }),
    role: v.validateRole(data.role),
    competitionIds: v.validateIdList(data.competitionIds, 'competitionIds'),
    extraPermissions: v.validateExtraPermissions(data.extraPermissions),
  };
  const result = await adminService.createAdmin(deps, {
    actor: actorOf(ctx), input, meta, continueUrl: config.adminLoginUrl,
  });
  return { admin: result.admin, setupLink: result.setupLink, promotedExistingUser: !result.createdAuthUser };
});

const adminUpdate = adminCallable({ permission: PERMISSIONS.ADMINS_MANAGE }, async (data, ctx, meta) => {
  const uid = v.validateId(data.uid, 'uid');
  const changes = {};
  if (data.displayName !== undefined) changes.displayName = v.cleanString(data.displayName, 'displayName', { min: 2, max: 80 });
  if (data.role !== undefined) changes.role = v.validateRole(data.role);
  if (data.competitionIds !== undefined) changes.competitionIds = v.validateIdList(data.competitionIds, 'competitionIds');
  if (data.extraPermissions !== undefined) changes.extraPermissions = v.validateExtraPermissions(data.extraPermissions);
  if (Object.keys(changes).length === 0) throw fail.invalid('No changes supplied.');
  const admin = await adminService.updateAdmin(deps, { actor: actorOf(ctx), uid, changes, meta });
  return { admin };
});

const adminSetStatus = adminCallable({ permission: PERMISSIONS.ADMINS_MANAGE }, async (data, ctx, meta) => {
  const uid = v.validateId(data.uid, 'uid');
  const status = v.validateEnum(data.status, Object.values(ADMIN_STATUS), 'status');
  const reason = v.cleanString(data.reason, 'reason', { min: 5, max: 500 });
  const admin = await adminService.setAdminStatus(deps, { actor: actorOf(ctx), uid, status, reason, meta });
  return { admin };
});

const adminGeneratePasswordLink = adminCallable({ permission: PERMISSIONS.ADMINS_MANAGE }, async (data, ctx, meta) => {
  const uid = v.validateId(data.uid, 'uid');
  const snap = await db.collection(COLLECTIONS.ADMINS).doc(uid).get();
  if (!snap.exists) throw fail.notFound('Administrator not found.');
  if (snap.get('status') !== ADMIN_STATUS.ACTIVE) throw fail.precondition('Reactivate the administrator first.');
  const link = await adminService.passwordSetupLink(auth, snap.get('email'), config.adminLoginUrl);
  await writeAudit(db, null, buildAuditEntry({
    action: 'admin.password_link', actor: actorOf(ctx), targetType: 'admin', targetId: uid,
    summary: `Generated a password setup link for ${snap.get('email')}`, meta,
  }, FieldValue));
  return { setupLink: link };
});

module.exports = { adminGetSelf, adminCreate, adminUpdate, adminSetStatus, adminGeneratePasswordLink };
