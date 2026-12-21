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
 * plus two DRAFT competitions so scoped roles have something to be assigned to. MFA policy is disabled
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

const PASSWORD = 'VoteArena!Dev2026';

async function seedCompetition({ db, FieldValue }, id, title, slug) {
  const now = Date.now();
  await db.collection(COLLECTIONS.COMPETITIONS).doc(id).set({
    competitionId: id, title, slug, description: `${title} — development seed data.`,
    logoUrl: null, bannerUrl: null,
    startDate: new Date(now + 86400000), endDate: new Date(now + 30 * 86400000), gracePeriodHours: 24,
    status: 'DRAFT', isPublic: false, pricePerVoteMinor: 10000, currency: 'NGN',
    minVoteQuantity: 1, maxVoteQuantity: 1000, resultVisibility: 'LIVE_LEADERBOARD', resultsPublished: false,
    bankAccountId: null, allowPublicRegistration: false, categories: [], contestantCount: 0,
    createdBy: 'seed', createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  });
}

async function main() {
  const ctx = context(PROJECT);
  await ensureSettings(ctx, { noMfaPolicy: true });
  await seedCompetition(ctx, 'seed-comp-a', 'Miss Delta 2027 (seed)', 'miss-delta-2027');
  await seedCompetition(ctx, 'seed-comp-b', 'Campus Star Awards (seed)', 'campus-star-awards');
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
