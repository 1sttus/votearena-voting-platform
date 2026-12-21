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
  // Firestore transaction contention (gRPC ABORTED) is transient, not a server fault: tell the client to retry.
  if (err && err.code === 10) return new HttpsError('aborted', 'The system is busy. Please try again in a moment.');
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

/**
 * Public (voter) callable. Requires a Firebase Auth session — the voting site signs visitors in
 * anonymously — plus App Check in production. Rate-limited per session and per (hashed) IP address.
 * @param {{name: string, perUser: number, perIp: number, windowMs?: number, requireAuth?: boolean}} opts
 */
function publicCallable(opts, handler) {
  return onCall({ ...baseOptions(), maxInstances: 50 }, async (request) => {
    try {
      if (opts.requireAuth !== false && (!request.auth || !request.auth.uid)) {
        throw fail.unauthenticated('Your session has expired. Refresh the page and try again.');
      }
      const meta = requestMeta(request);
      const windowMs = opts.windowMs || 10 * 60_000;
      if (request.auth) await enforceRateLimit(db, { action: `${opts.name}:uid`, identifier: request.auth.uid, limit: opts.perUser, windowMs });
      if (meta.ip) await enforceRateLimit(db, { action: `${opts.name}:ip`, identifier: meta.ip, limit: opts.perIp, windowMs });
      const data = requireObject(request.data ?? {});
      return await handler(data, { uid: request.auth ? request.auth.uid : null }, meta, request);
    } catch (err) {
      throw toHttpsError(err);
    }
  });
}

module.exports = { adminCallable, publicCallable, toHttpsError, baseOptions };
