'use strict';
const { COLLECTIONS } = require('./schema');

const SENSITIVE_KEYS = /pass(word)?|secret|token|link|credential|otp|code|pin/i;

/** Deep-copy a value for audit storage, redacting secrets and trimming large strings. */
function sanitise(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (depth > 4) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => sanitise(v, depth + 1));
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if (typeof value.toDate === 'function') return value.toDate().toISOString(); // Timestamp
    if (value.constructor && value.constructor.name === 'FieldValue') return '[server-value]';
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEYS.test(k) ? '[redacted]' : sanitise(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') return value.length > 1000 ? `${value.slice(0, 1000)}…` : value;
  return value;
}

/** Keep only changed top-level keys so audit entries stay small and readable. */
function diff(before, after) {
  const b = before || {};
  const a = after || {};
  const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
  const out = { before: {}, after: {} };
  for (const k of keys) {
    if (k === 'updatedAt' || k === 'createdAt') continue;
    if (JSON.stringify(sanitise(b[k])) !== JSON.stringify(sanitise(a[k]))) {
      out.before[k] = sanitise(b[k]);
      out.after[k] = sanitise(a[k]);
    }
  }
  return out;
}

/**
 * Build an audit-log document.
 * @param {object} p
 * @param {string} p.action e.g. "admin.create"
 * @param {{uid:string,email?:string,role?:string}|null} p.actor null for system actions
 */
function buildAuditEntry({ action, actor, targetType, targetId = null, competitionId = null, summary = '', before, after, meta = {} }, FieldValue) {
  return {
    action,
    actorUid: actor ? actor.uid : 'system',
    actorEmail: actor ? actor.email || null : null,
    actorRole: actor ? actor.role || null : 'SYSTEM',
    targetType,
    targetId,
    competitionId,
    summary: String(summary).slice(0, 500),
    changes: before !== undefined || after !== undefined ? diff(before, after) : null,
    metadata: { ipHash: meta.ipHash || null, userAgent: meta.userAgent || null },
    createdAt: FieldValue.serverTimestamp(),
  };
}

/** Write inside a transaction/batch when given one (atomic with the change), else directly. */
function writeAudit(db, txOrBatch, entry) {
  const ref = db.collection(COLLECTIONS.AUDIT_LOGS).doc();
  if (txOrBatch) txOrBatch.set(ref, entry);
  else return ref.set(entry).then(() => ref.id);
  return ref.id;
}

module.exports = { sanitise, diff, buildAuditEntry, writeAudit };
