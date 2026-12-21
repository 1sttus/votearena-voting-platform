#!/usr/bin/env node
'use strict';
/**
 * Create the FIRST VoteArena Super Administrator and default platform settings.
 *
 *   node functions/scripts/bootstrap-super-admin.js --project <id> --email you@example.com --name "Your Name"
 *
 * Options:
 *   --project <id>     Firebase project ID (or set GOOGLE_CLOUD_PROJECT)
 *   --email <email>    Super admin email (required)
 *   --name <name>      Display name (required)
 *   --force            Allow creating another super admin when one already exists
 *   --no-mfa-policy    Seed platform_settings/global with no MFA-required roles (use only until
 *                      Identity Platform MFA is enabled on the project; re-enable in Platform Settings)
 * Password: set BOOTSTRAP_ADMIN_PASSWORD (min 12 chars) in the environment to set it directly;
 * otherwise a one-time password-setup link is printed. Never pass passwords as CLI arguments.
 */
const { parseArgs, context } = require('./_admin-context');
const { createAdmin, activeSuperAdminCount } = require('../src/lib/adminService');
const { COLLECTIONS, SETTINGS_DOCS, DEFAULT_GLOBAL_SETTINGS, DEFAULT_PUBLIC_SETTINGS } = require('../src/lib/schema');
const { validateEmail, cleanString } = require('../src/lib/validation');
const { ROLES } = require('../src/lib/roles');

async function ensureSettings({ db, FieldValue }, { noMfaPolicy }) {
  const col = db.collection(COLLECTIONS.PLATFORM_SETTINGS);
  const [g, p] = await Promise.all([col.doc(SETTINGS_DOCS.GLOBAL).get(), col.doc(SETTINGS_DOCS.PUBLIC).get()]);
  const created = [];
  if (!g.exists) {
    const security = noMfaPolicy ? { mfaRequiredRoles: [] } : DEFAULT_GLOBAL_SETTINGS.security;
    await col.doc(SETTINGS_DOCS.GLOBAL).set({ ...DEFAULT_GLOBAL_SETTINGS, security, updatedAt: FieldValue.serverTimestamp(), updatedBy: 'bootstrap' });
    created.push('global');
  }
  if (!p.exists) {
    await col.doc(SETTINGS_DOCS.PUBLIC).set({ ...DEFAULT_PUBLIC_SETTINGS, updatedAt: FieldValue.serverTimestamp(), updatedBy: 'bootstrap' });
    created.push('public');
  }
  return created;
}

async function bootstrap(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const projectId = args.project || env.GOOGLE_CLOUD_PROJECT || env.GCLOUD_PROJECT;
  if (!projectId) throw new Error('Provide --project <firebase-project-id>.');
  const email = validateEmail(args.email);
  const displayName = cleanString(args.name, 'name', { min: 2, max: 80 });
  const password = env.BOOTSTRAP_ADMIN_PASSWORD || null;
  if (password && password.length < 12) throw new Error('BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters.');

  const ctx = context(projectId);
  const settingsCreated = await ensureSettings(ctx, { noMfaPolicy: Boolean(args['no-mfa-policy']) });
  const existing = await activeSuperAdminCount(ctx.db);
  if (existing > 0 && !args.force) {
    throw new Error(`${existing} active Super Administrator(s) already exist. Create further admins from the dashboard, or pass --force.`);
  }
  const result = await createAdmin(ctx, {
    actor: null,
    input: { email, displayName, role: ROLES.SUPER_ADMIN, competitionIds: [], extraPermissions: [] },
    password,
    continueUrl: env.ADMIN_LOGIN_URL || '',
  });
  return { ...result, settingsCreated, projectId };
}

if (require.main === module) {
  bootstrap()
    .then((r) => {
      console.log(`\n✔ Super Administrator ready in project "${r.projectId}"`);
      console.log(`  uid:   ${r.admin.uid}\n  email: ${r.admin.email}\n  MFA required: ${r.admin.mfaRequired}`);
      if (r.settingsCreated.length) console.log(`  platform_settings created: ${r.settingsCreated.join(', ')}`);
      if (r.setupLink) console.log(`\n  One-time password setup link (share only with the admin):\n  ${r.setupLink}\n`);
      process.exit(0);
    })
    .catch((e) => {
      console.error(`✖ Bootstrap failed: ${e.message}`);
      process.exit(1);
    });
}

module.exports = { bootstrap, ensureSettings };
