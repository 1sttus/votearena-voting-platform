#!/usr/bin/env node
'use strict';
/**
 * Runs inside `npm run dev` (firebase emulators:exec). Loads the demo data the first time, prints where
 * to go and how to sign in, then keeps the emulators running until you press Ctrl+C. Emulator data is
 * saved to .emulator-data on exit and restored on the next `npm run dev`.
 */
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
process.env.FIREBASE_STORAGE_EMULATOR_HOST ||= '127.0.0.1:9199';
const PROJECT = process.env.GCLOUD_PROJECT || 'demo-votearena';
if (!PROJECT.startsWith('demo-')) {
  console.error('Refusing to run: project ID must start with "demo-" (emulator only).');
  process.exit(1);
}

const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { context } = require('./_admin-context');
const { ensureDemoAccounts, DEMO_PASSWORD } = require('./_demo-accounts');

async function main() {
  const { db } = context(PROJECT);
  const seeded = (await db.collection('admins').limit(1).get()).size > 0;
  if (seeded) {
    console.log('\n✔ Using your saved local data (delete the .emulator-data folder to start fresh).');
  } else {
    console.log('\nLoading demo data (first run)…');
    execFileSync(process.execPath, [path.join(__dirname, 'seed-emulator.js')], { stdio: 'inherit', env: process.env });
  }
  // Make sure the three demo logins work, whatever state the saved data is in.
  const ctx = context(PROJECT);
  const repairs = await ensureDemoAccounts(ctx);
  for (const r of repairs) console.log(`✔ Repaired saved data: ${r}`);
  console.log('✔ Demo sign-in accounts checked');
  console.log(`
==============================================================
  VoteArena is running locally (fake project "${PROJECT}")

  Public site:     http://127.0.0.1:5000
  Admin console:   http://127.0.0.1:5000/admin/login
  Emulator data:   http://127.0.0.1:4000

  Sign in with any of these (password: ${DEMO_PASSWORD})
    super@votearena.test      Super Administrator
    verifier@votearena.test   Verification Administrator
    manager@votearena.test    Competition Manager

  Press Ctrl+C to stop. Your data is saved for next time.
==============================================================
`);
  // Keep running until the emulators are stopped.
  setInterval(() => {}, 1 << 30);
}

main().catch((e) => { console.error(e); process.exit(1); });
