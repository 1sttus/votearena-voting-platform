'use strict';
/**
 * The local demo sign-in accounts (emulator only), shared by seed-emulator.js and dev-session.js.
 * ensureDemoAccounts() makes sure each account can sign in with the demo password, repairing saved
 * emulator data where the admin records and the Auth accounts got out of step (for example when an
 * export on Ctrl+C was cut short).
 */
const { COLLECTIONS, ADMIN_STATUS } = require('../src/lib/schema');
const { createAdmin, syncClaims } = require('../src/lib/adminService');

const DEMO_PASSWORD = 'VoteArena!Dev2026';

const DEMO_ACCOUNTS = [
  { email: 'super@votearena.test', displayName: 'Ada Super', role: 'SUPER_ADMIN', competitionIds: [] },
  { email: 'verifier@votearena.test', displayName: 'Victor Verifier', role: 'VERIFICATION_ADMIN', competitionIds: ['seed-comp-a'] },
  { email: 'manager@votearena.test', displayName: 'Mona Manager', role: 'COMPETITION_MANAGER', competitionIds: ['seed-comp-b'] },
];

async function userByEmail(auth, email) {
  try {
    return await auth.getUserByEmail(email);
  } catch (e) {
    if (e.code === 'auth/user-not-found') return null;
    throw e;
  }
}

/** Returns a list of human-readable repairs made (empty when everything was already fine). */
async function ensureDemoAccounts(ctx) {
  const { db, auth, FieldValue } = ctx;
  const repairs = [];
  for (const a of DEMO_ACCOUNTS) {
    const adminSnap = await db.collection(COLLECTIONS.ADMINS).where('email', '==', a.email).limit(1).get();
    let user = await userByEmail(auth, a.email);

    if (adminSnap.empty) {
      // No admin record: create it (reuses an existing Auth account with this email if there is one).
      await createAdmin(ctx, { actor: null, input: { ...a, extraPermissions: [] }, password: DEMO_PASSWORD });
      user = await userByEmail(auth, a.email);
      repairs.push(`recreated administrator ${a.email}`);
    } else {
      const adminDoc = adminSnap.docs[0];
      const uid = adminDoc.id;
      if (user && user.uid !== uid) {
        await auth.deleteUser(user.uid); // stray login with the same email but no admin record
        user = null;
      }
      if (!user) {
        user = await auth.createUser({ uid, email: a.email, displayName: adminDoc.get('displayName') || a.displayName, password: DEMO_PASSWORD });
        repairs.push(`recreated sign-in account ${a.email}`);
      }
      if (adminDoc.get('status') !== ADMIN_STATUS.ACTIVE) {
        await adminDoc.ref.update({ status: ADMIN_STATUS.ACTIVE, updatedAt: FieldValue.serverTimestamp() });
        repairs.push(`reactivated ${a.email}`);
      }
      await syncClaims(auth, uid, (await adminDoc.ref.get()).data());
    }

    // Always reset to the documented demo password and make sure the login is enabled.
    await auth.updateUser(user.uid, { password: DEMO_PASSWORD, disabled: false });
  }
  return repairs;
}

module.exports = { DEMO_PASSWORD, DEMO_ACCOUNTS, ensureDemoAccounts };
