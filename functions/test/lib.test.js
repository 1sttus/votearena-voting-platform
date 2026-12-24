'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateWindow } = require('../src/lib/rateLimit');
const { sanitise, diff, buildAuditEntry } = require('../src/lib/audit');
const { deriveAdminFields, claimsFor, toAdminView } = require('../src/lib/adminService');
const { mergeGlobal } = require('../src/lib/settings');

test('rate-limit fixed window allows up to the limit then blocks until reset', () => {
  let state = null;
  const t0 = 1_000_000;
  for (let i = 1; i <= 3; i += 1) {
    const r = evaluateWindow(state, t0 + i, 3, 60_000);
    assert.equal(r.allowed, true);
    state = r.next;
  }
  const blocked = evaluateWindow(state, t0 + 10, 3, 60_000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterMs > 0);
  const reset = evaluateWindow(state, t0 + 1 + 60_000, 3, 60_000);
  assert.equal(reset.allowed, true);
  assert.equal(reset.next.count, 1);
  // clock skew backwards resets instead of locking forever
  assert.equal(evaluateWindow(state, t0 - 5000, 3, 60_000).allowed, true);
});

test('audit sanitiser redacts secrets and diff keeps only changed keys', () => {
  const s = sanitise({ password: 'x', setupLink: 'https://...', nested: { apiToken: 't', ok: 1 }, list: [1, 2] });
  assert.equal(s.password, '[redacted]');
  assert.equal(s.setupLink, '[redacted]');
  assert.equal(s.nested.apiToken, '[redacted]');
  assert.equal(s.nested.ok, 1);
  const d = diff({ a: 1, b: 2, updatedAt: 1 }, { a: 1, b: 3, c: 4, updatedAt: 2 });
  assert.deepEqual(d, { before: { b: 2, c: null }, after: { b: 3, c: 4 } });
});

test('audit entries record the actor or SYSTEM', () => {
  const FieldValue = { serverTimestamp: () => 'TS' };
  const e = buildAuditEntry({ action: 'x', actor: { uid: 'u', email: 'e', role: 'SUPER_ADMIN' }, targetType: 'admin', targetId: 't' }, FieldValue);
  assert.equal(e.actorUid, 'u');
  assert.equal(e.changes, null);
  assert.equal(e.createdAt, 'TS');
  const sys = buildAuditEntry({ action: 'x', actor: null, targetType: 'admin' }, FieldValue);
  assert.equal(sys.actorUid, 'system');
  assert.equal(sys.actorRole, 'SYSTEM');
});

test('derived admin fields: super admins are global, others scoped', () => {
  const s = deriveAdminFields({ role: 'SUPER_ADMIN', extraPermissions: ['payments.verify'], competitionIds: ['x'], mfaRequiredRoles: ['SUPER_ADMIN'] });
  assert.equal(s.allCompetitions, true);
  assert.deepEqual(s.competitionIds, []);
  assert.deepEqual(s.extraPermissions, []);
  assert.equal(s.mfaRequired, true);
  const m = deriveAdminFields({ role: 'COMPETITION_MANAGER', extraPermissions: ['payments.verify', 'admins.manage'], competitionIds: ['a', 'a', 'b'], mfaRequiredRoles: ['SUPER_ADMIN'] });
  assert.equal(m.allCompetitions, false);
  assert.deepEqual(m.competitionIds, ['a', 'b']);
  assert.deepEqual(m.extraPermissions, ['payments.verify']);
  assert.ok(m.permissions.includes('payments.verify'));
  assert.ok(!m.permissions.includes('admins.manage'));
  assert.equal(m.mfaRequired, false);
});

test('claims are cleared for suspended admins', () => {
  assert.deepEqual(claimsFor({ status: 'ACTIVE', role: 'SUPER_ADMIN' }), { role: 'SUPER_ADMIN', va_admin: true });
  assert.equal(claimsFor({ status: 'SUSPENDED', role: 'SUPER_ADMIN' }), null);
});

test('admin view converts timestamps and adds role label', () => {
  const view = toAdminView('u1', { email: 'a@b.co', role: 'VERIFICATION_ADMIN', createdAt: { toDate: () => new Date('2026-01-01T00:00:00Z') } });
  assert.equal(view.uid, 'u1');
  assert.equal(view.createdAt, '2026-01-01T00:00:00.000Z');
  assert.equal(view.roleLabel, 'Verification Administrator');
  assert.equal(view.lastLoginAt, null);
});

test('global settings merge with secure defaults', () => {
  assert.deepEqual(mergeGlobal(null).security.mfaRequiredRoles, ['SUPER_ADMIN', 'VERIFICATION_ADMIN']);
  assert.deepEqual(mergeGlobal({ security: { mfaRequiredRoles: [] } }).security.mfaRequiredRoles, []);
  assert.equal(mergeGlobal({}).bankAccountMode, 'PLATFORM');
});

test('client IP comes from the right of X-Forwarded-For, so a spoofed left entry is ignored', () => {
  const { clientIp } = require('../src/lib/requestMeta');
  const req = (xff, extra = {}) => ({ headers: { 'x-forwarded-for': xff }, ip: '6.6.6.6', ...extra });
  assert.equal(clientIp(req('1.2.3.4'), 1), '1.2.3.4');
  assert.equal(clientIp(req('9.9.9.9, 1.2.3.4'), 1), '1.2.3.4', 'client-supplied value on the left is not trusted');
  assert.equal(clientIp(req('9.9.9.9, 8.8.8.8, 1.2.3.4, 10.0.0.1'), 2), '1.2.3.4', 'one extra trusted proxy');
  assert.equal(clientIp(req('1.2.3.4'), 3), '1.2.3.4', 'more hops than entries falls back to the leftmost');
  assert.equal(clientIp({ headers: {}, socket: { remoteAddress: '5.5.5.5' } }, 1), '5.5.5.5');
  assert.equal(clientIp(null), '');
  process.env.TRUSTED_PROXY_HOPS = 'abc';
  assert.equal(require('../src/lib/requestMeta').trustedHops(), 1);
  delete process.env.TRUSTED_PROXY_HOPS;
});
