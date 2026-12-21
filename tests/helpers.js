'use strict';
/** Shared helpers for emulator-backed tests. */
const PROJECT_ID = 'demo-votearena';
const REGION = process.env.VA_FUNCTIONS_REGION || 'europe-west1';
const HOSTS = {
  firestore: { host: '127.0.0.1', port: 8080 },
  storage: { host: '127.0.0.1', port: 9199 },
  auth: 'http://127.0.0.1:9099',
  functions: 'http://127.0.0.1:5001',
};

async function clearFirestore() {
  const res = await fetch(`http://${HOSTS.firestore.host}:${HOSTS.firestore.port}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`clearFirestore failed: ${res.status}`);
}

async function clearAuth() {
  const res = await fetch(`${HOSTS.auth}/emulator/v1/projects/${PROJECT_ID}/accounts`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`clearAuth failed: ${res.status}`);
}

module.exports = { PROJECT_ID, REGION, HOSTS, clearFirestore, clearAuth };

// ---------- Auth emulator + callable helpers ----------

/** Sign in with email/password against the Auth emulator; returns { idToken, localId }. */
async function signIn(email, password) {
  const res = await fetch(`${HOSTS.auth}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`signIn failed: ${JSON.stringify(body)}`);
  return body;
}

/** Create a plain (non-admin) email/password user in the Auth emulator. */
async function signUp(email, password) {
  const res = await fetch(`${HOSTS.auth}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`signUp failed: ${JSON.stringify(body)}`);
  return body;
}

const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

/**
 * Build an unsigned emulator ID token. The Functions emulator does not verify signatures, which lets
 * tests present tokens a real project would only issue after a second-factor sign-in.
 */
function emulatorToken(uid, { email, secondFactor = null, provider = 'password', claims = {} } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: `https://securetoken.google.com/${PROJECT_ID}`, aud: PROJECT_ID, sub: uid, user_id: uid,
    auth_time: now, iat: now, exp: now + 3600, email, email_verified: false,
    firebase: { sign_in_provider: provider, identities: {}, ...(secondFactor ? { sign_in_second_factor: secondFactor } : {}) },
    ...claims,
  };
  return `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url(payload)}.`;
}

/** Call an HTTPS callable function. Returns { result } or { error: { status, message, details } }. */
async function call(name, data, idToken) {
  const res = await fetch(`${HOSTS.functions}/${PROJECT_ID}/${REGION}/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}) },
    body: JSON.stringify({ data: data ?? {} }),
  });
  const body = await res.json().catch(() => ({}));
  return body;
}

module.exports.signIn = signIn;
module.exports.signUp = signUp;
module.exports.emulatorToken = emulatorToken;
module.exports.call = call;
