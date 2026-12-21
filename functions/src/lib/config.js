'use strict';
/**
 * Backend runtime configuration. Values come from functions/.env (non-secret, loaded by the
 * Firebase CLI at deploy/emulation time) — see functions/.env.example. Nothing here is a credential:
 * the Admin SDK uses the runtime service account, never a key file in the repository.
 */

const isEmulator = process.env.FUNCTIONS_EMULATOR === 'true';

function bool(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}

function int(name, fallback) {
  const v = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const config = Object.freeze({
  isEmulator,
  region: process.env.FUNCTIONS_REGION || 'europe-west1',
  // App Check is enforced in production. The emulator has no attestation provider.
  enforceAppCheck: bool('ENFORCE_APP_CHECK', !isEmulator),
  // Used to hash IP addresses in audit logs/rate-limit keys (not reversible, not a credential).
  hashSalt: process.env.HASH_SALT || 'votearena-dev-salt',
  // Where the password-setup email/link continues to after the admin sets their password.
  adminLoginUrl: process.env.ADMIN_LOGIN_URL || '',
  rateLimits: {
    adminWritesPerMinute: int('RATE_LIMIT_ADMIN_WRITES_PER_MINUTE', 60),
    loginRecordsPerMinute: int('RATE_LIMIT_LOGIN_RECORDS_PER_MINUTE', 10),
  },
});

module.exports = { config };
