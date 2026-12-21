'use strict';
/**
 * Browser end-to-end tests for Phase 4: Payment Verification Centre (approve / reject), reversal from the
 * submissions page, vote ledger, manual adjustment and reconciliation on the contestants page.
 * Served by the Hosting emulator (production CSP applies) against the emulators. Run with: npm run test:e2e
 */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const { PROJECT_ID, clearFirestore, clearAuth } = require('../helpers');

process.env.GCLOUD_PROJECT = PROJECT_ID;
const fnDir = path.join(__dirname, '../../functions');
const { context } = require(path.join(fnDir, 'scripts/_admin-context.js'));

const BASE = 'http://127.0.0.1:5000';
const PASSWORD = 'VoteArena!Dev2026';
let browser;
let db;

before(async () => {
  await clearFirestore();
  await clearAuth();
  execFileSync(process.execPath, [path.join(fnDir, 'scripts/seed-emulator.js')], { stdio: 'pipe' });
  db = context(PROJECT_ID).db;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); });

async function adminPage(email, url) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.problems = [];
  page.on('pageerror', (e) => page.problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') page.problems.push(`console: ${m.text()}`);
    if (/Content Security Policy/i.test(m.text())) page.problems.push(`csp: ${m.text()}`);
  });
  await page.goto(`${BASE}/admin/login`);
  await page.fill('#email', email);
  await page.fill('#password', PASSWORD);
  await page.click('#login-submit');
  await page.waitForSelector('#va-app:not([hidden])', { timeout: 20000 });
  if (url) {
    await page.goto(`${BASE}${url}`, { waitUntil: 'load' });
    await page.waitForSelector('#va-app:not([hidden])', { timeout: 20000 });
  }
  return page;
}

const contestant = async (name) => (await db.collection('contestants').where('fullName', '==', name).get()).docs[0];

describe('payment verification centre', () => {
  test('verifier approves a payment only after completing the checklist; votes are credited once', async () => {
    const page = await adminPage('verifier@votearena.test', '/admin/payments');
    assert.ok(await page.$('nav a[href="/admin/payments"]'), 'nav shows Payment Verification');
    await page.waitForSelector('#pv-rows tr', { timeout: 20000 });
    const refs = await page.$$eval('#pv-rows tr td:first-child .va-mono', (els) => els.map((e) => e.textContent.trim()));
    assert.equal(refs.length, 2);
    await page.waitForFunction(() => document.querySelector('#pv-n-pending').textContent.trim() === '2');
    const firstRow = page.locator('#pv-rows tr').first();
    assert.match(await firstRow.textContent(), /Adaeze Okafor/, 'oldest proof first');

    await firstRow.locator('[data-action="review"]').click();
    await page.waitForSelector('.modal.show [data-act="approve"]');
    assert.match(await page.textContent('.modal.show'), /SEEDTX100000/);
    assert.match(await page.textContent('.modal.show'), /₦1,200/);
    const approve = page.locator('.modal.show [data-act="approve"]');
    assert.equal(await approve.isDisabled(), true);
    await page.check('#pv-c1');
    await page.check('#pv-c2');
    assert.equal(await approve.isDisabled(), true, 'all checks required');
    await page.check('#pv-c3');
    await page.fill('#pv-note', 'Statement line 3');
    await approve.click();
    await page.waitForSelector('.va-toast:has-text("12 votes credited")', { timeout: 20000 });
    await page.waitForFunction(() => document.querySelectorAll('#pv-rows tr').length === 1);
    await page.waitForFunction(() => document.querySelector('#pv-n-pending').textContent.trim() === '1');

    const k = await contestant('Adaeze Okafor');
    assert.equal(k.get('approvedVoteTotal'), 12);
    const ledger = await db.collection('vote_records').where('contestantId', '==', k.id).get();
    assert.equal(ledger.size, 1);
    assert.equal(ledger.docs[0].get('reason'), 'Statement line 3');
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });

  test('verifier rejects a payment with a reason; the queue empties', async () => {
    const page = await adminPage('verifier@votearena.test', '/admin/payments');
    await page.waitForSelector('#pv-rows tr [data-action="review"]', { timeout: 20000 });
    await page.click('#pv-rows tr [data-action="review"]');
    await page.waitForSelector('.modal.show [data-act="reject"]');
    await page.click('.modal.show [data-act="reject"]');
    await page.waitForSelector('#va-reason');
    await page.fill('#va-reason', 'No matching transfer on the statement');
    await page.click('.modal.show [data-confirm]');
    await page.waitForSelector('.va-toast:has-text("Payment rejected")', { timeout: 20000 });
    await page.waitForSelector('#pv-state:has-text("All caught up")');
    const s = (await db.collection('voting_submissions').where('bankTransactionReference', '==', 'SEEDTX100001').get()).docs[0];
    assert.equal(s.get('status'), 'REJECTED');
    assert.equal((await contestant('Blessing Etim')).get('approvedVoteTotal'), 0);
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });

  test('competition managers have no access to payment verification', async () => {
    const page = await adminPage('manager@votearena.test', '/admin/payments');
    assert.equal(await page.$('nav a[href="/admin/payments"]'), null);
    await page.waitForSelector('#va-page:has-text("Your role cannot verify payments")');
    await page.context().close();
  });
});

describe('reversal, ledger, adjustment and reconciliation', () => {
  test('super admin reverses an approved payment from the submissions page', async () => {
    const page = await adminPage('super@votearena.test', '/admin/submissions?status=APPROVED');
    await page.waitForSelector('#sub-rows tr [data-action="view"]', { timeout: 20000 });
    const ref = (await page.textContent('#sub-rows tr .va-mono')).trim();
    await page.click('#sub-rows tr [data-action="view"]');
    await page.click('.modal.show [data-act="reverse"]');
    await page.waitForSelector('#rv-reason');
    await page.fill('#rv-reason', 'Bank recalled the transfer (chargeback)');
    await page.fill('#rv-confirm', 'REVERSE WRONG');
    await page.click('.modal.show [data-go]');
    await page.waitForSelector('#rv-confirm.is-invalid');
    await page.fill('#rv-confirm', `REVERSE ${ref}`);
    await page.click('.modal.show [data-go]');
    await page.waitForSelector('.va-toast:has-text("12 votes removed")', { timeout: 20000 });
    assert.equal((await contestant('Adaeze Okafor')).get('approvedVoteTotal'), 0);
    await page.selectOption('#sub-status', 'REVERSED');
    await page.waitForSelector(`#sub-rows tr:has-text("${ref}") .va-badge:has-text("Reversed")`);
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });

  test('vote history, manual adjustment and reconciliation on the contestants page', async () => {
    const page = await adminPage('super@votearena.test', '/admin/contestants?c=seed-comp-a');
    await page.waitForSelector('#ct-rows tr:has-text("Adaeze Okafor") [data-action="ledger"]', { timeout: 20000 });
    await page.click('#ct-rows tr:has-text("Adaeze Okafor") [data-action="ledger"]');
    await page.waitForSelector('.modal.show tbody tr');
    const ledgerText = await page.textContent('.modal.show');
    assert.match(ledgerText, /Payment approved/);
    assert.match(ledgerText, /Payment reversed/);
    assert.match(ledgerText, /-12/);
    await page.click('.modal.show [data-bs-dismiss="modal"]');
    await page.waitForSelector('.modal.show', { state: 'detached' });

    await page.click('#ct-rows tr:has-text("Blessing Etim") [data-action="adjust"]');
    await page.waitForSelector('#adj-n');
    await page.fill('#adj-n', '30');
    await page.fill('#adj-reason', 'Offline payment approved by the board');
    await page.fill('#adj-confirm', 'adjust');
    await page.click('.modal.show [data-go]');
    await page.waitForSelector('.va-toast:has-text("New total: 30 votes")', { timeout: 20000 });
    await page.waitForSelector('#ct-rows tr:has-text("Blessing Etim") td:has-text("30")');

    await page.click('#ct-reconcile');
    await page.waitForSelector('.modal.show:has-text("Everything matches")', { timeout: 20000 });
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });

  test('voters see a reversed payment on the status page', async () => {
    const s = (await db.collection('voting_submissions').where('bankTransactionReference', '==', 'SEEDTX100000').get()).docs[0];
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/status?ref=${encodeURIComponent(s.get('paymentReference'))}`, { waitUntil: 'load' });
    await page.fill('#st-phone', '08031234567');
    await page.click('#st-submit');
    await page.waitForSelector('#st-result .va-card', { timeout: 20000 });
    assert.match(await page.textContent('#st-result'), /Reversed/);
    await ctx.close();
  });
});
