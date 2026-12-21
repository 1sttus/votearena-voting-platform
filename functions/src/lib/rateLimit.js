'use strict';
const { COLLECTIONS } = require('./schema');
const { saltedHash } = require('./hash');
const { fail } = require('./errors');

/**
 * Pure fixed-window evaluation. Returns the next counter state and whether the call is allowed.
 * @param {{count:number, windowStart:number}|null} state
 */
function evaluateWindow(state, nowMs, limit, windowMs) {
  if (!state || nowMs - state.windowStart >= windowMs || nowMs < state.windowStart) {
    return { allowed: true, next: { count: 1, windowStart: nowMs } };
  }
  if (state.count >= limit) return { allowed: false, next: state, retryAfterMs: state.windowStart + windowMs - nowMs };
  return { allowed: true, next: { count: state.count + 1, windowStart: state.windowStart } };
}

/**
 * Firestore-backed rate limiter (transactional fixed window). Keys are hashed so raw identifiers
 * (IP addresses, phone numbers) are never stored. Documents carry `expiresAt` for a TTL policy.
 */
async function enforceRateLimit(db, { action, identifier, limit, windowMs = 60_000 }) {
  const ref = db.collection(COLLECTIONS.RATE_LIMITS).doc(saltedHash(`${action}|${identifier}`));
  const allowed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const now = Date.now();
    const state = snap.exists ? { count: snap.get('count'), windowStart: snap.get('windowStart') } : null;
    const result = evaluateWindow(state, now, limit, windowMs);
    if (result.allowed) {
      tx.set(ref, { ...result.next, action, expiresAt: new Date(result.next.windowStart + windowMs * 2) });
    }
    return result.allowed;
  });
  if (!allowed) throw fail.rateLimited();
}

module.exports = { evaluateWindow, enforceRateLimit };
