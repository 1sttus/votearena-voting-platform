#!/usr/bin/env node
'use strict';
/**
 * Seed the LOCAL Emulator Suite with development accounts. Refuses to run against a real project.
 *
 *   npm run seed          (with `npm run emulators` running in another terminal)
 *
 * Creates (password for all: VoteArena!Dev2026):
 *   super@votearena.test         SUPER_ADMIN
 *   verifier@votearena.test      VERIFICATION_ADMIN  (assigned to seed competition A)
 *   manager@votearena.test       COMPETITION_MANAGER (assigned to seed competition B)
 * plus a platform bank account, three competitions (open with a live leaderboard, upcoming, draft) with
 * contestants, and a few public vote submissions. MFA policy is disabled
 * because the Auth emulator does not support TOTP.
 */
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
process.env.FIREBASE_STORAGE_EMULATOR_HOST ||= '127.0.0.1:9199';

const PROJECT = process.env.GCLOUD_PROJECT || 'demo-votearena';
if (!PROJECT.startsWith('demo-')) {
  console.error('Refusing to seed: project ID must start with "demo-" (emulator only).');
  process.exit(1);
}

const { context } = require('./_admin-context');
const { createAdmin } = require('../src/lib/adminService');
const { ensureSettings } = require('./bootstrap-super-admin');
const { COLLECTIONS } = require('../src/lib/schema');
const { getStorage } = require('firebase-admin/storage');
const { createCompetition, changeCompetitionStatus } = require('../src/lib/competitionService');
const { createContestant } = require('../src/lib/contestantService');
const { createBankAccount } = require('../src/lib/bankAccountService');
const { createSubmission, submitPayment } = require('../src/lib/votingService');

const PASSWORD = 'VoteArena!Dev2026';

// Seed data goes through the same services as the callables, so locks, projections and audit
// entries are created exactly as in production.
const SYSTEM = { uid: 'seed', email: 'seed@votearena.test', role: 'SUPER_ADMIN', mfaSatisfied: true, can: () => true, inScope: () => true, assert: () => {} };
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();

const CONTESTANTS = {
  'seed-comp-a': [
    ['Adaeze Okafor', 'Pageant', 'Law student and advocate for girls’ education across the Niger Delta.'],
    ['Blessing Etim', 'Pageant', 'Nurse, runner and founder of a community health outreach.'],
    ['Chioma Bello', 'Pageant', 'Software developer teaching coding to secondary school students.'],
    ['Damilola Ade', 'Pageant', 'Fashion designer championing locally made textiles.'],
    ['Ese Omoregie', 'Pageant', 'Environmental science graduate running a recycling start-up.'],
    ['Funke Ibrahim', 'Pageant', 'Journalist focused on youth employment stories.'],
  ],
  'seed-comp-b': [
    ['Kelechi Nwosu', 'Music', 'Afro-fusion singer and campus choir director.'],
    ['Tobi Adeyemi', 'Comedy', 'Stand-up comedian and content creator.'],
    ['Zainab Musa', 'Dance', 'Choreographer leading the campus dance crew.'],
  ],
};

async function seedData(ctx) {
  const { db, FieldValue } = ctx;
  const storage = getStorage();
  const deps = { db, storage, FieldValue };
  const now = Date.now();
  const existing = await db.collection(COLLECTIONS.COMPETITIONS).doc('seed-comp-a').get();
  if (existing.exists) { console.log('• Seed competitions already exist — skipping data.'); return; }

  const bankAccountId = await createBankAccount(deps, SYSTEM, { bankName: 'Guaranty Trust Bank', accountName: 'VoteArena Demo Ltd', accountNumber: '0123456789', scope: 'PLATFORM', label: 'Demo collections' });
  await db.collection(COLLECTIONS.PLATFORM_SETTINGS).doc('global').set({ platformBankAccountId: bankAccountId }, { merge: true });
  await db.collection(COLLECTIONS.PLATFORM_SETTINGS).doc('public').set({ supportEmail: 'support@votearena.test', supportPhone: '+234 800 000 0000' }, { merge: true });

  const comps = [
    { competitionId: 'seed-comp-a', title: 'Miss Delta 2027', description: 'The search for Delta State’s next ambassador of culture, beauty and purpose.', startDate: iso(now - DAY), endDate: iso(now + 14 * DAY), pricePerVoteMinor: 10000, maxVoteQuantity: 1000, resultVisibility: 'LIVE_LEADERBOARD', categories: ['Pageant'], featured: true, publish: true },
    { competitionId: 'seed-comp-b', title: 'Campus Star Awards', description: 'Celebrating the most talented students on campus.', startDate: iso(now + 3 * DAY), endDate: iso(now + 30 * DAY), pricePerVoteMinor: 5000, maxVoteQuantity: 500, resultVisibility: 'COUNTS_ONLY', categories: ['Music', 'Comedy', 'Dance'], publish: true },
    { competitionId: 'seed-comp-c', title: 'Lagos Chef Challenge', description: 'Draft competition — not yet published.', startDate: iso(now + 10 * DAY), endDate: iso(now + 40 * DAY), pricePerVoteMinor: 20000, resultVisibility: 'HIDDEN', categories: [] },
  ];
  for (const { publish, ...c } of comps) {
    await createCompetition(deps, SYSTEM, c);
    const list = CONTESTANTS[c.competitionId] || [];
    for (const [i, [fullName, category, biography]] of list.entries()) {
      await createContestant(deps, SYSTEM, { competitionId: c.competitionId, fullName, contestantNumber: i + 1, category, biography, featured: i === 0 });
    }
    if (publish) await changeCompetitionStatus(deps, SYSTEM, c.competitionId, 'publish', { bankAccountResolvable: async () => true });
    console.log(`✔ competition ${c.title} (${list.length} contestants${publish ? ', published' : ', draft'})`);
  }

  // A few public vote submissions so the dashboard has activity. None are approved: the two pending ones
  // are left for the Payment Verification Centre (/admin/payments).
  const kids = (await db.collection(COLLECTIONS.CONTESTANTS).where('competitionId', '==', 'seed-comp-a').orderBy('contestantNumber').get()).docs;
  const voters = [['Tunde Bello', '08031234567', 12], ['Ngozi Eze', '08051234567', 50], ['Ibrahim Sani', '07061234567', 5]];
  for (const [i, [fullName, phone, qty]] of voters.entries()) {
    const sub = await createSubmission({ db, FieldValue }, { uid: `seed-voter-${i}`, data: { competitionId: 'seed-comp-a', contestantId: kids[i].id, voteQuantity: qty, consent: true, voter: { fullName, phone } } });
    if (i < 2) await submitPayment({ db, storage, FieldValue }, { uid: `seed-voter-${i}`, data: { submissionId: sub.submissionId, bankTransactionReference: `SEEDTX${100000 + i}`, payerName: fullName } });
  }
  console.log('✔ 3 vote submissions (2 pending verification, 1 awaiting payment)');
}

async function main() {
  const ctx = context(PROJECT);
  await ensureSettings(ctx, { noMfaPolicy: true });
  await seedData(ctx);
  const accounts = [
    { email: 'super@votearena.test', displayName: 'Ada Super', role: 'SUPER_ADMIN', competitionIds: [] },
    { email: 'verifier@votearena.test', displayName: 'Victor Verifier', role: 'VERIFICATION_ADMIN', competitionIds: ['seed-comp-a'] },
    { email: 'manager@votearena.test', displayName: 'Mona Manager', role: 'COMPETITION_MANAGER', competitionIds: ['seed-comp-b'] },
  ];
  for (const a of accounts) {
    try {
      await createAdmin(ctx, { actor: null, input: { ...a, extraPermissions: [] }, password: PASSWORD });
      console.log(`✔ ${a.role.padEnd(20)} ${a.email}`);
    } catch (e) {
      console.log(`• ${a.email}: ${e.message}`);
    }
  }
  console.log(`\nPassword for all seed accounts: ${PASSWORD}`);
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
