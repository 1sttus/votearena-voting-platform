'use strict';
/**
 * Browser end-to-end tests for the Phase 1 admin UI, served by the Hosting emulator (so the production
 * CSP/security headers apply) against the Auth, Firestore and Functions emulators.
 * Run with: npm run test:e2e
 */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const { clearFirestore, clearAuth } = require('../helpers');

const BASE = 'http://127.0.0.1:5000';
const PASSWORD = 'VoteArena!Dev2026';
let browser;

before(async () => {
  await clearFirestore();
  await clearAuth();
  execFileSync(process.execPath, [path.join(__dirname, '../../functions/scripts/seed-emulator.js')], { stdio: 'pipe' });
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); });

/** New isolated browser context + page that records console errors and CSP violations. */
async function newPage() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.problems = [];
  page.on('pageerror', (e) => page.problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    const t = m.text();
    // 400s from deliberately wrong passwords are expected; everything else is a defect.
    if (m.type() === 'error' && !/status of 400/.test(t)) page.problems.push(`console: ${t}`);
    if (/Content Security Policy/i.test(t)) page.problems.push(`csp: ${t}`);
  });
  return page;
}

async function login(page, email, password = PASSWORD) {
  await page.goto(`${BASE}/admin/login`);
  await page.fill('#email', email);
  await page.fill('#password', password);
  await page.click('#login-submit');
}

async function waitForApp(page) {
  await page.waitForSelector('#va-app:not([hidden])', { timeout: 20000 });
}

describe('admin authentication', () => {
  test('unauthenticated visitors are redirected to sign in', async () => {
    const page = await newPage();
    await page.goto(`${BASE}/admin/administrators`);
    await page.waitForURL(/\/admin\/login\?next=/);
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });

  test('invalid credentials show a generic error', async () => {
    const page = await newPage();
    await login(page, 'super@votearena.test', 'wrong-password');
    await page.waitForSelector('#va-alert.alert-danger');
    assert.match(await page.textContent('#va-alert'), /Incorrect email or password/);
    assert.equal(await page.inputValue('#password'), '', 'password field is cleared');
    await page.context().close();
  });

  test('super admin signs in and sees live statistics and activity', async () => {
    const page = await newPage();
    await login(page, 'super@votearena.test');
    await page.waitForURL(/\/admin\/?$/);
    await waitForApp(page);
    assert.match(await page.textContent('#ov-name'), /Ada Super/);
    await page.waitForFunction(() => document.querySelector('#stat-0') && /^\d+$/.test(document.querySelector('#stat-0').textContent.trim()));
    assert.equal((await page.textContent('#stat-0')).trim(), '3');
    await page.waitForSelector('#ov-audit .list-group-item');
    assert.match(await page.textContent('#ov-audit'), /Signed in/);
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });
});

describe('administrator management UI', () => {
  test('create a scoped administrator, then suspend them', async () => {
    const page = await newPage();
    await login(page, 'super@votearena.test');
    await waitForApp(page);
    await page.goto(`${BASE}/admin/administrators`);
    await waitForApp(page);
    await page.waitForSelector('#adm-rows tr');
    assert.equal(await page.locator('#adm-rows tr').count(), 3);

    await page.click('#adm-new');
    await page.waitForSelector('#admin-form');
    await page.click('#f-submit'); // empty form → client validation, no request
    assert.equal(await page.locator('#admin-form.was-validated').count(), 1);
    await page.fill('#f-name', 'Kemi Checker');
    await page.fill('#f-email', 'kemi@votearena.test');
    await page.check('#comp-seed-comp-a');
    await page.check('#perm-reports\\.financial');
    await page.click('#f-submit');
    await page.waitForSelector('#setup-link');
    assert.match(await page.inputValue('#setup-link'), /oobCode=/);
    await page.click('.modal.show .modal-footer [data-bs-dismiss="modal"]');
    await page.waitForFunction(() => document.querySelectorAll('#adm-rows tr').length === 4);

    const row = page.locator('#adm-rows tr', { hasText: 'kemi@votearena.test' });
    await row.locator('[data-action="suspend"]').click();
    await page.waitForSelector('#va-reason');
    await page.click('.modal.show [data-confirm]'); // reason required
    assert.equal(await page.locator('#va-reason.is-invalid').count(), 1);
    await page.fill('#va-reason', 'Test suspension from e2e');
    await page.click('.modal.show [data-confirm]');
    await page.waitForSelector('.va-toast');
    await page.locator('#adm-rows tr', { hasText: 'kemi@votearena.test' }).locator('text=Suspended').waitFor();
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });

  test('a suspended administrator cannot sign in', async () => {
    const page = await newPage();
    // Suspend a seeded account (known password) through the UI, then try to sign in with it.
    await login(page, 'super@votearena.test');
    await waitForApp(page);
    await page.goto(`${BASE}/admin/administrators`);
    await page.waitForSelector('#adm-rows tr');
    await page.locator('#adm-rows tr', { hasText: 'verifier@votearena.test' }).locator('[data-action="suspend"]').click();
    await page.fill('#va-reason', 'Suspended for e2e test');
    await page.click('.modal.show [data-confirm]');
    await page.locator('#adm-rows tr', { hasText: 'verifier@votearena.test' }).locator('text=Suspended').waitFor();
    await page.click('#va-logout');
    await page.waitForURL(/\/admin\/login/);

    await login(page, 'verifier@votearena.test');
    await page.waitForSelector('#va-alert.alert-danger');
    assert.match(await page.textContent('#va-alert'), /suspended/i);
    await page.context().close();
  });
});

describe('role restrictions in the UI', () => {
  test('competition manager sees no platform administration', async () => {
    const page = await newPage();
    await login(page, 'manager@votearena.test');
    await page.waitForURL(/\/admin\/?$/);
    await waitForApp(page);
    assert.equal(await page.locator('a[href="/admin/administrators"]').count(), 0);
    assert.equal(await page.locator('a[href="/admin/settings"]').count(), 0);
    assert.equal(await page.locator('#ov-stats').isHidden(), true, 'admin statistics hidden from managers');
    assert.equal(await page.locator('#ov-audit-section').isHidden(), true, 'audit log hidden from managers');
    await page.waitForFunction(() => document.querySelector('#ov-scope').textContent.trim().length > 0);
    assert.match(await page.textContent('#ov-scope'), /Campus Star Awards/);

    await page.goto(`${BASE}/admin/administrators`);
    await waitForApp(page);
    assert.match(await page.textContent('#va-page'), /Not available/);
    await page.goto(`${BASE}/admin/settings`);
    await waitForApp(page);
    assert.match(await page.textContent('#va-page'), /Not available/);
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });

  test('security page banner only appears when MFA is required', async () => {
    const page = await newPage();
    await login(page, 'manager@votearena.test');
    await waitForApp(page);
    await page.goto(`${BASE}/admin/security`);
    await waitForApp(page);
    assert.equal(await page.locator('#sec-required').isHidden(), true);
    await page.context().close();
  });
});
