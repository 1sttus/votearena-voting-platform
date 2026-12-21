'use strict';
const { db, FieldValue } = require('../lib/firebase');
const { adminCallable } = require('../lib/callable');
const { PERMISSIONS, ROLES } = require('../lib/roles');
const { COLLECTIONS, SETTINGS_DOCS, BANK_ACCOUNT_MODE } = require('../lib/schema');
const v = require('../lib/validation');
const { getGlobalSettings, getPublicSettings } = require('../lib/settings');
const { recomputeMfaRequirement } = require('../lib/adminService');
const { buildAuditEntry, writeAudit } = require('../lib/audit');
const { fail } = require('../lib/errors');

function parsePublic(input) {
  v.requireObject(input, 'public');
  const out = {};
  if (input.platformName !== undefined) out.platformName = v.cleanString(input.platformName, 'platformName', { min: 2, max: 60 });
  if (input.tagline !== undefined) out.tagline = v.cleanString(input.tagline, 'tagline', { max: 120, optional: true });
  if (input.supportEmail !== undefined) out.supportEmail = v.validateEmail(input.supportEmail, 'supportEmail', { optional: true });
  if (input.supportPhone !== undefined) out.supportPhone = input.supportPhone ? v.validateNigerianPhone(input.supportPhone, 'supportPhone') : '';
  if (input.defaultCurrency !== undefined) out.defaultCurrency = v.validateEnum(input.defaultCurrency, ['NGN'], 'defaultCurrency');
  return out;
}

function parseGlobal(input) {
  v.requireObject(input, 'global');
  const out = {};
  if (input.bankAccountMode !== undefined) out.bankAccountMode = v.validateEnum(input.bankAccountMode, Object.values(BANK_ACCOUNT_MODE), 'bankAccountMode');
  if (input.platformBankAccountId !== undefined) {
    out.platformBankAccountId = input.platformBankAccountId ? v.validateId(input.platformBankAccountId, 'platformBankAccountId') : null;
  }
  if (input.security !== undefined) {
    v.requireObject(input.security, 'security');
    const roles = input.security.mfaRequiredRoles;
    if (!Array.isArray(roles)) throw new v.ValidationError('mfaRequiredRoles must be a list.', 'mfaRequiredRoles');
    const cleaned = [...new Set(roles.map((r) => v.validateRole(r, 'mfaRequiredRoles')))];
    out.security = { mfaRequiredRoles: cleaned };
  }
  return out;
}

/** Update whitelisted platform settings. Bank account selection is handled by bank-account functions (Phase 4). */
const settingsUpdate = adminCallable({ permission: PERMISSIONS.SETTINGS_MANAGE }, async (data, ctx, meta) => {
  const pub = data.public !== undefined ? parsePublic(data.public) : {};
  const glob = data.global !== undefined ? parseGlobal(data.global) : {};
  if (!Object.keys(pub).length && !Object.keys(glob).length) throw fail.invalid('No settings supplied.');

  // Note: turning MFA off for every role is permitted (e.g. before Identity Platform is enabled); it is
  // audited below and reported back so the UI can warn. Enabling it for the caller's own role is also
  // permitted — the response tells the UI the caller must enrol before further privileged calls.
  if (glob.platformBankAccountId) {
    const acct = await db.collection(COLLECTIONS.BANK_ACCOUNTS).doc(glob.platformBankAccountId).get();
    if (!acct.exists || acct.get('status') !== 'ACTIVE' || acct.get('scope') !== 'PLATFORM') {
      throw new v.ValidationError('Choose an active platform-wide bank account.', 'platformBankAccountId');
    }
  }
  const actor = { uid: ctx.uid, email: ctx.email, role: ctx.role };
  const beforeGlobal = await getGlobalSettings(db);
  const beforePublic = await getPublicSettings(db);
  const batch = db.batch();
  const col = db.collection(COLLECTIONS.PLATFORM_SETTINGS);
  if (Object.keys(pub).length) {
    batch.set(col.doc(SETTINGS_DOCS.PUBLIC), { ...pub, updatedAt: FieldValue.serverTimestamp(), updatedBy: ctx.uid }, { merge: true });
  }
  if (Object.keys(glob).length) {
    batch.set(col.doc(SETTINGS_DOCS.GLOBAL), { ...glob, updatedAt: FieldValue.serverTimestamp(), updatedBy: ctx.uid }, { merge: true });
  }
  writeAudit(db, batch, buildAuditEntry({
    action: 'settings.update', actor, targetType: 'platform_settings', targetId: 'platform',
    summary: 'Updated platform settings',
    before: { public: beforePublic, global: beforeGlobal },
    after: { public: { ...beforePublic, ...pub }, global: { ...beforeGlobal, ...glob } },
    meta,
  }, FieldValue));
  await batch.commit();

  let adminsUpdated = 0;
  if (glob.security) adminsUpdated = await recomputeMfaRequirement({ db, FieldValue }, glob.security.mfaRequiredRoles);

  const callerNowNeedsMfa = Boolean(glob.security && glob.security.mfaRequiredRoles.includes(ctx.role) && !ctx.mfaSatisfied);
  return {
    public: await getPublicSettings(db),
    global: await getGlobalSettings(db),
    adminsUpdated,
    callerNowNeedsMfa,
    superAdminMfaDisabled: Boolean(glob.security && !glob.security.mfaRequiredRoles.includes(ROLES.SUPER_ADMIN)),
  };
});

module.exports = { settingsUpdate };
