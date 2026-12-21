'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/lib/roles');

const { ROLES, PERMISSIONS: P } = R;

test('super admin has every permission', () => {
  assert.deepEqual(R.computePermissions(ROLES.SUPER_ADMIN), [...R.ALL_PERMISSIONS]);
});

test('super admin ignores extra grants (nothing to add, nothing leaks)', () => {
  assert.deepEqual(R.normaliseExtraPermissions(ROLES.SUPER_ADMIN, [P.PAYMENTS_VERIFY]), []);
});

test('verification admin defaults match the permission matrix', () => {
  const perms = R.computePermissions(ROLES.VERIFICATION_ADMIN);
  assert.deepEqual(perms, [P.COMPETITIONS_READ, P.CONTESTANTS_READ, P.SUBMISSIONS_READ, P.PAYMENTS_VERIFY]);
  for (const forbidden of [P.SETTINGS_MANAGE, P.BANK_ACCOUNTS_MANAGE, P.ADMINS_MANAGE, P.VOTES_ADJUST, P.CONTESTANTS_MANAGE]) {
    assert.ok(!perms.includes(forbidden), `${forbidden} must not be granted`);
  }
});

test('competition manager cannot verify payments unless granted', () => {
  const base = R.computePermissions(ROLES.COMPETITION_MANAGER);
  assert.ok(base.includes(P.CONTESTANTS_MANAGE));
  assert.ok(!base.includes(P.PAYMENTS_VERIFY));
  const granted = R.computePermissions(ROLES.COMPETITION_MANAGER, [P.PAYMENTS_VERIFY, P.SUBMISSIONS_READ]);
  assert.ok(granted.includes(P.PAYMENTS_VERIFY));
  assert.ok(granted.includes(P.SUBMISSIONS_READ));
});

test('platform-level permissions can never be granted as extras', () => {
  const perms = R.computePermissions(ROLES.COMPETITION_MANAGER, [
    P.ADMINS_MANAGE, P.SETTINGS_MANAGE, P.BANK_ACCOUNTS_MANAGE, P.VOTES_ADJUST, P.AUDIT_READ, P.RESULTS_PUBLISH, 'made.up',
  ]);
  assert.deepEqual(perms, R.computePermissions(ROLES.COMPETITION_MANAGER));
  assert.deepEqual(R.normaliseExtraPermissions(ROLES.VERIFICATION_ADMIN, [P.ADMINS_MANAGE, P.PAYMENTS_VERIFY, P.REPORTS_FINANCIAL]), [P.REPORTS_FINANCIAL]);
});

test('unknown role throws', () => {
  assert.throws(() => R.computePermissions('ROOT'), /Unknown role/);
  assert.equal(R.isValidRole('ROOT'), false);
  assert.equal(R.isValidRole('__proto__'), false);
});

test('adminHasPermission enforces status, permission and competition scope', () => {
  const manager = { status: 'ACTIVE', permissions: R.computePermissions(ROLES.COMPETITION_MANAGER), competitionIds: ['c1'], allCompetitions: false };
  assert.equal(R.adminHasPermission(manager, P.CONTESTANTS_MANAGE, 'c1'), true);
  assert.equal(R.adminHasPermission(manager, P.CONTESTANTS_MANAGE, 'c2'), false);
  assert.equal(R.adminHasPermission(manager, P.PAYMENTS_VERIFY, 'c1'), false);
  assert.equal(R.adminHasPermission({ ...manager, status: 'SUSPENDED' }, P.CONTESTANTS_MANAGE, 'c1'), false);
  const superAdmin = { status: 'ACTIVE', permissions: R.computePermissions(ROLES.SUPER_ADMIN), competitionIds: [], allCompetitions: true };
  assert.equal(R.adminHasPermission(superAdmin, P.PAYMENTS_VERIFY, 'any'), true);
  assert.equal(R.adminHasPermission(null, P.COMPETITIONS_READ), false);
});

test('MFA requirement follows the policy roles', () => {
  assert.equal(R.computeMfaRequired(ROLES.SUPER_ADMIN, ['SUPER_ADMIN']), true);
  assert.equal(R.computeMfaRequired(ROLES.COMPETITION_MANAGER, ['SUPER_ADMIN']), false);
  assert.equal(R.computeMfaRequired(ROLES.SUPER_ADMIN, []), false);
  assert.equal(R.computeMfaRequired(ROLES.SUPER_ADMIN, undefined), false);
});
