'use strict';
/**
 * Secure callable factory. Every admin callable gets, in order:
 *   App Check (production) → authentication → admins/{uid} active check → MFA policy →
 *   permission (+ competition scope) → per-admin rate limit → validated handler.
 * Unknown errors are logged server-side and surfaced as a generic 'internal' error.
 */
const { onCall } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const { config } = require('./config');
const { db } = require('./firebase');
const { requireAdmin } = require('./authz');
const { enforceRateLimit } = require('./rateLimit');
const { requestMeta } = require('./requestMeta');
const { ValidationError, requireObject } = require('./validation');
const { fail, HttpsError } = require('./errors');

function toHttpsError(err) {
  if (err instanceof HttpsError) return err;
  if (err instanceof ValidationError) return fail.invalid(err.message, { field: err.field });
  if (err && typeof err.code === 'string' && err.code.startsWith('auth/')) {
    if (err.code === 'auth/email-already-exists') return fail.exists('This email is already in use.');
    if (err.code === 'auth/invalid-email') return fail.invalid('The email address is invalid.');
    if (err.code === 'auth/invalid-password') return fail.invalid('The password does not meet requirements.');
  }
  logger.error('Unhandled function error', { message: err && err.message, stack: err && err.stack });
  return fail.internal();
}

const baseOptions = () => ({
  region: config.region,
  enforceAppCheck: config.enforceAppCheck,
  memory: '256MiB',
  timeoutSeconds: 60,
  maxInstances: 20,
});

/**
 * @param {object} opts
 * @param {string} [opts.permission] permission required (unscoped)
 * @param {boolean} [opts.allowWithoutMfa]
 * @param {boolean} [opts.write] apply the admin write rate limit (default true)
 * @param {(data:object, ctx:object, meta:object, request:object)=>Promise<any>} handler
 */
function adminCallable(opts, handler) {
  return onCall(baseOptions(), async (request) => {
    try {
      const ctx = await requireAdmin(db, request, { permission: opts.permission, allowWithoutMfa: opts.allowWithoutMfa });
      if (opts.write !== false) {
        await enforceRateLimit(db, {
          action: 'admin-write', identifier: ctx.uid, limit: config.rateLimits.adminWritesPerMinute,
        });
      }
      const data = requireObject(request.data ?? {});
      const meta = requestMeta(request);
      return await handler(data, ctx, meta, request);
    } catch (err) {
      throw toHttpsError(err);
    }
  });
}

module.exports = { adminCallable, toHttpsError, baseOptions };
