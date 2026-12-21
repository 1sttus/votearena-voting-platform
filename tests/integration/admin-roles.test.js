'use strict';
/**
 * Integration tests for the administrator role system, run against the Auth, Firestore and Functions
 * emulators. Exercises the real deployed callables over HTTP.
 */
const { test, before, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { PROJECT_ID, clearFirestore, clearAuth, signIn, signUp, emulatorToken, call } = require('../helpers');

process.env.GCLOUD_PROJECT = PROJECT_ID;
const fnDir = path.join(__dirname, '../../functions');
const { bootstrap } = require(path.join(fnDir, 'scripts/bootstrap-super-admin.js'));
const { context } = require(path.join(fnDir, 'scripts/_admin-context.js'));
const adminService = require(path.join(fnDir, 'src/lib/adminService.js'));
const { enforceRateLimit } = require(path.join(fnDir, 'src/lib/rateLimit.js'));

const SUPER = { email: 'root@votearena.test', password: 'Sup3r-Secure-Pass!' };
let ctx;
let superUid;
let superMfa; // token presenting a second factor
const T = {}; // shared state between ordered tests

const expectError = (res, status) => {
  assert.ok(res.error, `expected ${status} error, got ${JSON.stringify(res).slice(0, 300)}`);
  assert.equal(res.error.status, status, res.error.message);
};

before(async () => {
  await clearFirestore();
  await clearAuth();
  ctx = context(PROJECT_ID);
  await ctx.db.collection('competitions').doc('comp-a').set({ competitionId: 'comp-a', title: 'Comp A', isPublic: false });
  await ctx.db.collection('competitions').doc('comp-b').set({ competitionId: 'comp-b', title: 'Comp B', isPublic: false });
});

describe('bootstrap', () => {
  test('creates the first super admin and default (MFA-on) settings', async () => {
    const r = await bootstrap(['--project', PROJECT_ID, '--email', SUPER.email, '--name', 'Root Admin'],
      { ...process.env, BOOTSTRAP_ADMIN_PASSWORD: SUPER.password });
    superUid = r.admin.uid;
    assert.equal(r.admin.role, 'SUPER_ADMIN');
    assert.equal(r.admin.mfaRequired, true);
    assert.equal(r.admin.allCompetitions, true);
    assert.deepEqual(r.settingsCreated.sort(), ['global', 'public']);
    const user = await ctx.auth.getUser(superUid);
    assert.deepEqual(user.customClaims, { role: 'SUPER_ADMIN', va_admin: true });
    const audit = await ctx.db.collection('audit_logs').where('action', '==', 'admin.bootstrap').get();
    assert.equal(audit.size, 1);
    superMfa = emulatorToken(superUid, { email: SUPER.email, secondFactor: 'totp' });
  });

  test('refuses to create a second super admin without --force', async () => {
    await assert.rejects(
      bootstrap(['--project', PROJECT_ID, '--email', 'other@votearena.test', '--name', 'Other'], { ...process.env }),
      /already exist/,
    );
  });
});

describe('authentication and MFA enforcement', () => {
  test('unauthenticated calls are rejected', async () => {
    expectError(await call('adminGetSelf', {}), 'UNAUTHENTICATED');
    expectError(await call('adminCreate', { email: 'x@y.co' }), 'UNAUTHENTICATED');
  });

  test('a signed-in non-admin is denied', async () => {
    const u = await signUp('plain@votearena.test', 'Plain-user-pass1');
    expectError(await call('adminGetSelf', {}, u.idToken), 'PERMISSION_DENIED');
  });

  test('anonymous voter sessions are denied', async () => {
    expectError(await call('adminGetSelf', {}, emulatorToken('anon-1', { provider: 'anonymous' })), 'PERMISSION_DENIED');
  });

  test('invalid password sign-in fails', async () => {
    await assert.rejects(signIn(SUPER.email, 'wrong-password'), /INVALID_PASSWORD|INVALID_LOGIN_CREDENTIALS/);
  });

  test('valid login without second factor: profile readable, privileged actions blocked', async () => {
    const { idToken } = await signIn(SUPER.email, SUPER.password);
    const self = await call('adminGetSelf', { recordLogin: true }, idToken);
    assert.ok(self.result, JSON.stringify(self));
    assert.equal(self.result.admin.role, 'SUPER_ADMIN');
    assert.equal(self.result.mfaSatisfied, false);
    const create = await call('adminCreate', { email: 'v@votearena.test', displayName: 'Ver', role: 'VERIFICATION_ADMIN' }, idToken);
    expectError(create, 'FAILED_PRECONDITION');
    assert.equal(create.error.details.reason, 'mfa-required');
  });

  test('with a second factor, the super admin is fully authorised and login is audited', async () => {
    const self = await call('adminGetSelf', {}, superMfa);
    assert.equal(self.result.mfaSatisfied, true);
    assert.equal(self.result.admin.permissions.length, 19);
    const logins = await ctx.db.collection('audit_logs').where('action', '==', 'auth.login').get();
    assert.equal(logins.size, 1);
    const adminDoc = await ctx.db.collection('admins').doc(superUid).get();
    assert.ok(adminDoc.get('lastLoginAt'));
  });
});

describe('administrator management', () => {
  test('super admin creates a scoped verification admin with a setup link', async () => {
    const res = await call('adminCreate', {
      email: 'Verifier@VoteArena.test', displayName: 'Vera Verifier', role: 'VERIFICATION_ADMIN', competitionIds: ['comp-a'],
    }, superMfa);
    assert.ok(res.result, JSON.stringify(res));
    const a = res.result.admin;
    T.verifierUid = a.uid;
    assert.equal(a.email, 'verifier@votearena.test');
    assert.deepEqual(a.permissions, ['competitions.read', 'contestants.read', 'submissions.read', 'payments.verify']);
    assert.deepEqual(a.competitionIds, ['comp-a']);
    assert.equal(a.allCompetitions, false);
    assert.equal(a.mfaRequired, true);
    assert.match(res.result.setupLink, /oobCode=/);
    const user = await ctx.auth.getUser(a.uid);
    assert.deepEqual(user.customClaims, { role: 'VERIFICATION_ADMIN', va_admin: true });
    const audit = await ctx.db.collection('audit_logs').where('targetId', '==', a.uid).get();
    assert.equal(audit.docs[0].get('action'), 'admin.create');
    assert.equal(audit.docs[0].get('actorUid'), superUid);
  });

  test('competition manager can be granted payment verification explicitly', async () => {
    const res = await call('adminCreate', {
      email: 'manager@votearena.test', displayName: 'Mo Manager', role: 'COMPETITION_MANAGER',
      competitionIds: ['comp-b'], extraPermissions: ['payments.verify'],
    }, superMfa);
    assert.ok(res.result, JSON.stringify(res));
    T.managerUid = res.result.admin.uid;
    assert.ok(res.result.admin.permissions.includes('payments.verify'));
    assert.ok(res.result.admin.permissions.includes('contestants.manage'));
    assert.equal(res.result.admin.mfaRequired, false);
  });

  test('input validation rejects bad payloads', async () => {
    const base = { email: 'new@votearena.test', displayName: 'New Admin', role: 'VERIFICATION_ADMIN' };
    expectError(await call('adminCreate', { ...base, email: 'not-an-email' }, superMfa), 'INVALID_ARGUMENT');
    expectError(await call('adminCreate', { ...base, role: 'ROOT' }, superMfa), 'INVALID_ARGUMENT');
    expectError(await call('adminCreate', { ...base, extraPermissions: ['admins.manage'] }, superMfa), 'INVALID_ARGUMENT');
    expectError(await call('adminCreate', { ...base, competitionIds: ['does-not-exist'] }, superMfa), 'INVALID_ARGUMENT');
    expectError(await call('adminCreate', { ...base, displayName: 'x' }, superMfa), 'INVALID_ARGUMENT');
    // The failed attempt with an unknown competition must not leave an orphaned Auth user behind.
    await assert.rejects(ctx.auth.getUserByEmail('new@votearena.test'), /no user record/i);
  });

  test('duplicate administrator email is rejected', async () => {
    expectError(await call('adminCreate', {
      email: 'verifier@votearena.test', displayName: 'Dup', role: 'VERIFICATION_ADMIN',
    }, superMfa), 'ALREADY_EXISTS');
  });

  test('an existing non-admin account can be promoted', async () => {
    const res = await call('adminCreate', { email: 'plain@votearena.test', displayName: 'Plain Promoted', role: 'COMPETITION_MANAGER' }, superMfa);
    assert.ok(res.result, JSON.stringify(res));
    assert.equal(res.result.promotedExistingUser, true);
    T.promotedUid = res.result.admin.uid;
  });

  test('non-super roles cannot manage administrators or settings', async () => {
    const verifier = emulatorToken(T.verifierUid, { email: 'verifier@votearena.test', secondFactor: 'totp' });
    expectError(await call('adminCreate', { email: 'z@votearena.test', displayName: 'Zed', role: 'SUPER_ADMIN' }, verifier), 'PERMISSION_DENIED');
    expectError(await call('adminUpdate', { uid: T.managerUid, role: 'SUPER_ADMIN' }, verifier), 'PERMISSION_DENIED');
    expectError(await call('adminSetStatus', { uid: superUid, status: 'SUSPENDED', reason: 'take over' }, verifier), 'PERMISSION_DENIED');
    expectError(await call('settingsUpdate', { public: { platformName: 'Hacked' } }, verifier), 'PERMISSION_DENIED');
    const manager = emulatorToken(T.managerUid, { email: 'manager@votearena.test' });
    expectError(await call('adminUpdate', { uid: T.managerUid, extraPermissions: ['reports.financial'] }, manager), 'PERMISSION_DENIED');
  });

  test('verification admin without a second factor is blocked by MFA policy', async () => {
    const res = await call('adminGetSelf', {}, emulatorToken(T.verifierUid, { email: 'verifier@votearena.test' }));
    assert.equal(res.result.mfaSatisfied, false);
  });

  test('role change recomputes permissions, scope, MFA flag and claims', async () => {
    const res = await call('adminUpdate', { uid: T.managerUid, role: 'VERIFICATION_ADMIN', competitionIds: ['comp-a', 'comp-b'] }, superMfa);
    assert.ok(res.result, JSON.stringify(res));
    const a = res.result.admin;
    assert.equal(a.role, 'VERIFICATION_ADMIN');
    assert.deepEqual(a.competitionIds, ['comp-a', 'comp-b']);
    assert.ok(!a.permissions.includes('contestants.manage'));
    assert.deepEqual(a.extraPermissions, [], 'payments.verify is a default of the new role, so not an extra');
    assert.equal(a.mfaRequired, true);
    const user = await ctx.auth.getUser(T.managerUid);
    assert.equal(user.customClaims.role, 'VERIFICATION_ADMIN');
    const audit = await ctx.db.collection('audit_logs').where('action', '==', 'admin.update').get();
    assert.equal(audit.size, 1);
    assert.deepEqual(audit.docs[0].get('changes.after.role'), 'VERIFICATION_ADMIN');
  });

  test('administrators cannot change their own role or status', async () => {
    expectError(await call('adminUpdate', { uid: superUid, displayName: 'Me' }, superMfa), 'PERMISSION_DENIED');
    expectError(await call('adminSetStatus', { uid: superUid, status: 'SUSPENDED', reason: 'testing self' }, superMfa), 'PERMISSION_DENIED');
  });

  test('the last active super admin cannot be demoted or suspended', async () => {
    const deps = { db: ctx.db, auth: ctx.auth, FieldValue: ctx.FieldValue };
    await assert.rejects(adminService.updateAdmin(deps, { actor: null, uid: superUid, changes: { role: 'COMPETITION_MANAGER' } }), /last active Super Administrator/);
    await assert.rejects(adminService.setAdminStatus(deps, { actor: null, uid: superUid, status: 'SUSPENDED', reason: 'x' }), /last active Super Administrator/);
  });

  test('suspension disables the account and blocks further access; reactivation restores it', async () => {
    expectError(await call('adminSetStatus', { uid: T.verifierUid, status: 'SUSPENDED', reason: 'no' }, superMfa), 'INVALID_ARGUMENT');
    const res = await call('adminSetStatus', { uid: T.verifierUid, status: 'SUSPENDED', reason: 'Left the organisation' }, superMfa);
    assert.equal(res.result.admin.status, 'SUSPENDED');
    const user = await ctx.auth.getUser(T.verifierUid);
    assert.equal(user.disabled, true);
    assert.ok(!user.customClaims || !user.customClaims.role, 'claims must be cleared');
    const verifier = emulatorToken(T.verifierUid, { email: 'verifier@votearena.test', secondFactor: 'totp' });
    expectError(await call('adminGetSelf', {}, verifier), 'PERMISSION_DENIED');
    expectError(await call('adminSetStatus', { uid: T.verifierUid, status: 'SUSPENDED', reason: 'Again please' }, superMfa), 'FAILED_PRECONDITION');

    const back = await call('adminSetStatus', { uid: T.verifierUid, status: 'ACTIVE', reason: 'Returned to the team' }, superMfa);
    assert.equal(back.result.admin.status, 'ACTIVE');
    assert.equal((await ctx.auth.getUser(T.verifierUid)).disabled, false);
    assert.ok((await call('adminGetSelf', {}, verifier)).result);
  });

  test('password setup links can be regenerated and are audited', async () => {
    const res = await call('adminGeneratePasswordLink', { uid: T.verifierUid }, superMfa);
    assert.match(res.result.setupLink, /oobCode=/);
    const audit = await ctx.db.collection('audit_logs').where('action', '==', 'admin.password_link').get();
    assert.equal(audit.size, 1);
    assert.equal(JSON.stringify(audit.docs[0].data()).includes('oobCode'), false, 'links must never be written to audit logs');
    expectError(await call('adminGeneratePasswordLink', { uid: 'nope' }, superMfa), 'NOT_FOUND');
  });
});

describe('platform settings', () => {
  test('validates input', async () => {
    expectError(await call('settingsUpdate', {}, superMfa), 'INVALID_ARGUMENT');
    expectError(await call('settingsUpdate', { global: { bankAccountMode: 'CRYPTO' } }, superMfa), 'INVALID_ARGUMENT');
    expectError(await call('settingsUpdate', { global: { security: { mfaRequiredRoles: ['ROOT'] } } }, superMfa), 'INVALID_ARGUMENT');
    expectError(await call('settingsUpdate', { public: { supportPhone: '123' } }, superMfa), 'INVALID_ARGUMENT');
  });

  test('changing the MFA policy recomputes every admin and is audited', async () => {
    const res = await call('settingsUpdate', {
      public: { platformName: 'VoteArena NG', supportPhone: '08031234567' },
      global: { security: { mfaRequiredRoles: ['SUPER_ADMIN'] } },
    }, superMfa);
    assert.ok(res.result, JSON.stringify(res));
    assert.equal(res.result.public.platformName, 'VoteArena NG');
    assert.equal(res.result.public.supportPhone, '+2348031234567');
    assert.deepEqual(res.result.global.security.mfaRequiredRoles, ['SUPER_ADMIN']);
    assert.ok(res.result.adminsUpdated >= 2);
    const v = await ctx.db.collection('admins').doc(T.verifierUid).get();
    assert.equal(v.get('mfaRequired'), false);
    const s = await ctx.db.collection('admins').doc(superUid).get();
    assert.equal(s.get('mfaRequired'), true);
    // The verifier now works without a second factor.
    const plain = await call('adminGetSelf', {}, emulatorToken(T.verifierUid, { email: 'verifier@votearena.test' }));
    assert.equal(plain.result.mfaSatisfied, true);
    const audit = await ctx.db.collection('audit_logs').where('action', '==', 'settings.update').get();
    assert.equal(audit.size, 1);
  });
});

describe('rate limiting', () => {
  test('blocks calls beyond the window limit', async () => {
    const opts = { action: 'test-action', identifier: 'user-1', limit: 3, windowMs: 60_000 };
    for (let i = 0; i < 3; i += 1) await enforceRateLimit(ctx.db, opts);
    await assert.rejects(enforceRateLimit(ctx.db, opts), (e) => e.code === 'resource-exhausted');
    await enforceRateLimit(ctx.db, { ...opts, identifier: 'user-2' }); // separate key unaffected
  });
});
