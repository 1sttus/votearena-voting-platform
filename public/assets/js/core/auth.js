/**
 * Administrator authentication: email/password, TOTP multi-factor sign-in, session guard.
 * The browser never decides authorisation; it asks the backend (adminGetSelf), and Firestore rules
 * independently enforce every read.
 */
import { auth } from './firebase.js';
import { callFn, ApiError } from './api.js';
import {
  onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail,
  getMultiFactorResolver, TotpMultiFactorGenerator, setPersistence, browserSessionPersistence,
  EmailAuthProvider, reauthenticateWithCredential,
} from '../../vendor/firebase.js';

const LOGIN_RECORDED_KEY = 'va.loginRecorded';

export function currentUser() {
  return auth.currentUser;
}

export function waitForUser() {
  return new Promise((resolve) => {
    const unsub = onAuthStateChanged(auth, (user) => { unsub(); resolve(user); });
  });
}

/**
 * Step 1 of sign-in. Resolves { status: 'ok' } or { status: 'mfa', resolver, hint } when a TOTP code is
 * needed. Admin sessions use session persistence (cleared when the browser tab closes).
 */
export async function signInAdmin(email, password) {
  await setPersistence(auth, browserSessionPersistence);
  try {
    await signInWithEmailAndPassword(auth, email.trim(), password);
    sessionStorage.removeItem(LOGIN_RECORDED_KEY);
    return { status: 'ok' };
  } catch (e) {
    if (e.code === 'auth/multi-factor-auth-required') {
      const resolver = getMultiFactorResolver(auth, e);
      const hint = resolver.hints.find((h) => h.factorId === TotpMultiFactorGenerator.FACTOR_ID);
      if (!hint) throw new ApiError('unsupported-factor', 'Your account uses a second factor this site does not support. Contact a Super Administrator.');
      return { status: 'mfa', resolver, hint };
    }
    throw e;
  }
}

/** Step 2 of sign-in: verify the 6-digit TOTP code. */
export async function completeTotpSignIn(resolver, hint, code) {
  const assertion = TotpMultiFactorGenerator.assertionForSignIn(hint.uid, code.trim());
  await resolver.resolveSignIn(assertion);
  sessionStorage.removeItem(LOGIN_RECORDED_KEY);
}

export function requestPasswordReset(email) {
  return sendPasswordResetEmail(auth, email.trim());
}

export async function logout(reason) {
  sessionStorage.removeItem(LOGIN_RECORDED_KEY);
  await signOut(auth);
  const q = reason ? `?reason=${encodeURIComponent(reason)}` : '';
  window.location.replace(`/admin/login${q}`);
}

/**
 * Guard for admin pages. Resolves to the session or redirects.
 * @param {{allowMfaPending?: boolean}} [opts] allowMfaPending: page is usable before MFA enrolment
 */
export async function requireAdmin(opts = {}) {
  const user = await waitForUser();
  if (!user || user.isAnonymous) {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.replace(`/admin/login?next=${next}`);
    return new Promise(() => {});
  }
  let profile;
  try {
    const recordLogin = !sessionStorage.getItem(LOGIN_RECORDED_KEY);
    profile = await callFn('adminGetSelf', { recordLogin });
    if (recordLogin) sessionStorage.setItem(LOGIN_RECORDED_KEY, '1');
  } catch (e) {
    if (e.code === 'permission-denied' || e.code === 'unauthenticated') {
      await logout(e.message.includes('suspended') ? 'suspended' : 'not-admin');
      return new Promise(() => {});
    }
    throw e;
  }
  if (profile.claimsRefreshed) await user.getIdToken(true);

  const session = {
    user,
    admin: profile.admin,
    mfaSatisfied: profile.mfaSatisfied,
    roleLabels: profile.roleLabels,
    grantablePermissions: profile.grantablePermissions,
    roleDefaults: profile.roleDefaults,
    can: (permission) => profile.admin.permissions.includes(permission),
  };
  if (!session.mfaSatisfied && !opts.allowMfaPending) {
    window.location.replace('/admin/security?enroll=required');
    return new Promise(() => {});
  }
  return session;
}

/**
 * Re-authenticate the current user (needed before MFA enrolment and password changes).
 * If the account already has a second factor, `promptTotp()` must resolve to a 6-digit code.
 */
export async function reauthenticate(password, promptTotp) {
  const user = auth.currentUser;
  const credential = EmailAuthProvider.credential(user.email, password);
  try {
    await reauthenticateWithCredential(user, credential);
  } catch (e) {
    if (e.code !== 'auth/multi-factor-auth-required') throw e;
    const resolver = getMultiFactorResolver(auth, e);
    const hint = resolver.hints.find((h) => h.factorId === TotpMultiFactorGenerator.FACTOR_ID);
    if (!hint) throw e;
    const code = await promptTotp();
    if (!code) throw new ApiError('cancelled', 'Verification cancelled.');
    await resolver.resolveSignIn(TotpMultiFactorGenerator.assertionForSignIn(hint.uid, code));
  }
}
