'use strict';
/**
 * Browser end-to-end tests for Phases 2 and 3: admin competition/contestant management and the public
 * voting journey, served by the Hosting emulator (production CSP applies) against the emulators.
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
const S = {};

before(async () => {
  await clearFirestore();
  await clearAuth();
  execFileSync(process.execPath, [path.join(__dirname, '../../functions/scripts/seed-emulator.js')], { stdio: 'pipe' });
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); });

async function newPage(viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.problems = [];
  page.on('pageerror', (e) => page.problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') page.problems.push(`console: ${m.text()}`);
    if (/Content Security Policy/i.test(m.text())) page.problems.push(`csp: ${m.text()}`);
  });
  return page;
}

async function adminPage(email) {
  const page = await newPage();
  await page.goto(`${BASE}/admin/login`);
  await page.fill('#email', email);
  await page.fill('#password', PASSWORD);
  await page.click('#login-submit');
  await page.waitForSelector('#va-app:not([hidden])', { timeout: 20000 });
  return page;
}

async function tinyPng(page) {
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 80; c.height = 80;
    const x = c.getContext('2d');
    x.fillStyle = '#c9a227'; x.fillRect(0, 0, 80, 80);
    return c.toDataURL('image/png').split(',')[1];
  });
  return { name: 'image.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') };
}

const localInput = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

describe('admin: competitions and contestants', () => {
  test('dashboard shows competition KPIs and charts', async () => {
    const page = await adminPage('super@votearena.test');
    await page.waitForFunction(() => document.querySelectorAll('#ov-kpis .va-stat-value').length >= 5
      && ![...document.querySelectorAll('#ov-kpis .va-stat-value')].some((e) => e.querySelector('.va-skeleton')), null, { timeout: 20000 });
    const kpis = await page.$$eval('#ov-kpis .va-stat-value', (els) => els.map((e) => e.textContent.trim()));
    assert.equal(kpis[0], '3', 'three seed competitions');
    assert.equal(kpis[1], '1', 'one open for voting');
    assert.equal(kpis[3], '9', 'nine contestants');
    await page.waitForSelector('#ch-daily', { state: 'attached' });
    await page.waitForFunction(() => document.querySelector('#ch-daily-table table'), null, { timeout: 20000 });
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });

  test('create a competition with a logo, add a contestant with a photo, then publish', async () => {
    const page = await adminPage('super@votearena.test');
    await page.goto(`${BASE}/admin/competitions`);
    await page.waitForSelector('#cmp-rows tr');
    await page.click('#cmp-new');
    await page.waitForSelector('#cmp-form');
    await page.fill('#c-title', 'Abuja Talent Hunt');
    await page.fill('#c-start', localInput(Date.now() - 3600_000));
    await page.fill('#c-end', localInput(Date.now() + 7 * 86400_000));
    await page.fill('#c-price', '150');
    await page.fill('#c-cats', 'Music, Dance');
    await page.setInputFiles('[data-upload="logo"] [data-file]', await tinyPng(page));
    await page.waitForSelector('[data-upload="logo"] [data-hint]:has-text("Ready")');
    await page.click('#c-submit');
    await page.waitForSelector('#cmp-rows tr:has-text("Abuja Talent Hunt") img.va-thumb', { timeout: 20000 });

    await page.click('#cmp-rows tr:has-text("Abuja Talent Hunt") a[title="Contestants"]');
    await page.waitForSelector('#ct-new:not([hidden])');
    await page.click('#ct-new');
    await page.waitForSelector('#ct-form');
    await page.fill('#k-name', 'Musa Danjuma');
    await page.selectOption('#k-cat', 'Music');
    await page.fill('#k-bio', 'Guitarist from Kaduna.');
    await page.setInputFiles('[data-upload="photo"] [data-file]', await tinyPng(page));
    await page.waitForSelector('[data-upload="photo"] [data-hint]:has-text("Ready")');
    await page.click('#k-submit');
    await page.waitForSelector('#ct-rows tr:has-text("Musa Danjuma") img.va-thumb', { timeout: 20000 });

    // Duplicate contestant number is rejected server-side and shown on the field.
    await page.click('#ct-new');
    await page.waitForSelector('#ct-form');
    await page.fill('#k-num', '1');
    await page.fill('#k-name', 'Duplicate Number');
    await page.click('#k-submit');
    await page.waitForSelector('#ct-form .is-invalid[name="contestantNumber"]', { timeout: 20000 });
    await page.click('.modal.show [data-bs-dismiss="modal"]');

    await page.goto(`${BASE}/admin/competitions`);
    await page.waitForSelector('#cmp-rows tr:has-text("Abuja Talent Hunt")');
    await page.click('#cmp-rows tr:has-text("Abuja Talent Hunt") .dropdown-toggle');
    await page.click('#cmp-rows tr:has-text("Abuja Talent Hunt") [data-action="publish"]');
    await page.click('.modal.show [data-confirm]');
    await page.waitForSelector('.va-toast.success:has-text("Active")', { timeout: 20000 });
    assert.deepEqual(page.problems.filter((p) => !/status of 409/.test(p)), []);
    await page.context().close();
  });

  test('competition managers see only their competitions and cannot create', async () => {
    const page = await adminPage('manager@votearena.test');
    const nav = await page.$$eval('.va-nav-link', (l) => l.map((x) => x.textContent.trim()));
    assert.ok(nav.includes('Competitions') && nav.includes('Contestants'));
    assert.ok(!nav.includes('Bank Accounts') && !nav.includes('Voting Submissions'));
    await page.goto(`${BASE}/admin/competitions`);
    await page.waitForSelector('#cmp-rows tr');
    const titles = await page.$$eval('#cmp-rows .va-row-title', (r) => r.map((x) => x.textContent.trim()));
    assert.deepEqual(titles, ['Campus Star Awards']);
    assert.equal(await page.$eval('#cmp-new', (b) => b.hidden), true);
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });
});

describe('public site and voting', () => {
  test('homepage lists open competitions and platform stats', async () => {
    const page = await newPage();
    await page.goto(BASE);
    await page.waitForSelector('#hm-active .va-comp-card');
    const titles = await page.$$eval('#hm-active .va-comp-card h3', (h) => h.map((x) => x.textContent));
    assert.ok(titles.includes('Miss Delta 2027'));
    assert.ok(titles.includes('Abuja Talent Hunt'));
    await page.waitForFunction(() => document.querySelector('[data-stat="competitions"]').textContent !== '—');
    assert.equal(await page.textContent('[data-stat="competitions"]'), '3', 'drafts are not counted publicly');
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });

  test('draft competitions are not reachable publicly', async () => {
    const page = await newPage();
    await page.goto(`${BASE}/competition/lagos-chef-challenge`);
    await page.waitForSelector('.va-state h3:has-text("Competition not found")');
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });

  test('competition page, contestant profile and hidden vote totals', async () => {
    const page = await newPage();
    await page.goto(`${BASE}/competition/miss-delta-2027`);
    await page.waitForSelector('#cp-grid .va-contestant-card');
    assert.equal(await page.$$eval('#cp-grid .va-contestant-card', (c) => c.length), 6);
    await page.fill('#cp-search', 'Chioma');
    assert.equal(await page.$$eval('#cp-grid .va-contestant-card', (c) => c.length), 1);
    await page.click('#cp-grid .va-contestant-card a.btn-soft');
    await page.waitForURL(/\/competition\/miss-delta-2027\/contestant\/chioma-bello$/);
    await page.waitForSelector('h1:has-text("Chioma Bello")');
    assert.ok(await page.$('a.btn-primary[href*="/vote?competition=seed-comp-a"]'));

    // Campus Star Awards is COUNTS_ONLY and upcoming: totals visible, no ranks, no vote buttons.
    await page.goto(`${BASE}/competition/campus-star-awards`);
    await page.waitForSelector('#cp-grid .va-contestant-card');
    assert.equal(await page.$$eval('#cp-grid .va-contestant-card .rank', (r) => r.length), 0);
    assert.equal(await page.$$eval('#cp-grid a[href^="/vote"]', (r) => r.length), 0);
    assert.ok(await page.$('#cp-countdown'));
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });

  test('full vote: calculator → reference and bank details → payment proof with receipt → status lookup', async () => {
    const page = await newPage({ width: 390, height: 844 });
    await page.goto(`${BASE}/competition/miss-delta-2027/contestant/blessing-etim`);
    await page.click('a.btn-primary[href^="/vote"]');
    await page.waitForSelector('#vt-form');
    assert.equal(await page.$eval('#vt-contestant', (s) => s.options[s.selectedIndex].text), '#2 — Blessing Etim');
    await page.click('[data-qty="50"]');
    assert.equal(await page.textContent('#vt-total'), '₦5,000');
    await page.click('[data-step="1"]');
    assert.equal(await page.textContent('#vt-total'), '₦5,100');

    // Client validation blocks a bad phone number before anything is sent.
    await page.fill('#vt-name', 'Grace Okon');
    await page.fill('#vt-phone', '12345');
    await page.check('#vt-consent');
    await page.click('#vt-submit');
    await page.waitForSelector('#vt-phone:invalid');

    await page.fill('#vt-phone', '0812 345 6789');
    await page.click('#vt-submit');
    await page.waitForSelector('#vt-pay', { timeout: 20000 });
    S.reference = (await page.textContent('#vt-ref')).trim();
    assert.match(S.reference, /^VA-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.match(await page.textContent('.va-bank'), /0123456789/);
    assert.match(await page.textContent('#vt-root'), /₦5,100/);

    await page.fill('#vt-txref', 'E2E-TX-778899');
    await page.setInputFiles('#vt-receipt', await tinyPng(page));
    await page.click('#vt-pay-submit');
    await page.waitForSelector('h1:has-text("Payment proof received")', { timeout: 20000 });

    await page.click('#vt-root a:has-text("Check status")');
    await page.waitForURL(/\/status\?ref=/);
    await page.fill('#st-phone', '08123456789');
    await page.click('#st-submit');
    await page.waitForSelector('#st-result .va-card');
    assert.match(await page.textContent('#st-result'), /Pending verification/);
    assert.match(await page.textContent('#st-result'), /Blessing Etim/);
    assert.equal((await page.textContent('#st-result')).includes('Grace'), false, 'voter name is not echoed');

    // Wrong phone → generic not-found.
    await page.fill('#st-phone', '08000000000');
    await page.click('#st-submit');
    await page.waitForSelector('#st-ref.is-invalid');
    assert.deepEqual(page.problems.filter((p) => !/status of 404/.test(p)), []);
    await page.context().close();
  });

  test('the verifier sees the submission with its receipt', async () => {
    const page = await adminPage('verifier@votearena.test');
    await page.goto(`${BASE}/admin/submissions`);
    await page.waitForSelector(`#sub-rows tr:has-text("${S.reference}")`);
    await page.click(`#sub-rows tr:has-text("${S.reference}") [data-action="view"]`);
    await page.waitForSelector('.modal.show [data-receipt] img', { timeout: 20000 });
    assert.match(await page.textContent('.modal.show'), /E2E-TX-778899/);
    assert.match(await page.textContent('.modal.show'), /Grace Okon/);
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });
});
