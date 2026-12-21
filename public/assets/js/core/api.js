/** Callable-function wrapper with consistent, user-safe error messages. */
import { functions } from './firebase.js';
import { httpsCallable } from '../../vendor/firebase.js';

export class ApiError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.details = details || null;
  }
}

const FALLBACK = {
  unauthenticated: 'Your session has expired. Please sign in again.',
  'permission-denied': 'You do not have permission to do that.',
  'resource-exhausted': 'Too many requests. Please wait a moment and try again.',
  unavailable: 'The service is temporarily unavailable. Check your connection and retry.',
  internal: 'Something went wrong on our side. Please try again.',
  'deadline-exceeded': 'The request timed out. Please try again.',
};

const AUTH_MESSAGES = {
  'auth/invalid-credential': 'Incorrect email or password.',
  'auth/invalid-login-credentials': 'Incorrect email or password.',
  'auth/wrong-password': 'Incorrect email or password.',
  'auth/user-not-found': 'Incorrect email or password.',
  'auth/invalid-email': 'Enter a valid email address.',
  'auth/user-disabled': 'This account has been suspended. Contact a Super Administrator.',
  'auth/too-many-requests': 'Too many attempts. Wait a few minutes, or reset your password.',
  'auth/network-request-failed': 'Network error. Check your connection and try again.',
  'auth/invalid-verification-code': 'That code is not valid. Check your authenticator app and try again.',
  'auth/requires-recent-login': 'For your security, please confirm your password and try again.',
  'auth/weak-password': 'Choose a stronger password (at least 12 characters).',
  'auth/missing-password': 'Enter your password.',
  'auth/operation-not-allowed': 'This sign-in method is not enabled for the project.',
  'auth/unsupported-first-factor': 'Multi-factor authentication requires an email/password account.',
  'auth/maximum-second-factor-count-exceeded': 'You have reached the maximum number of second factors.',
};

export function friendlyError(err) {
  if (!err) return 'Unexpected error.';
  if (err instanceof ApiError) return err.message;
  if (typeof err.code === 'string' && AUTH_MESSAGES[err.code]) return AUTH_MESSAGES[err.code];
  if (typeof err.code === 'string' && err.code.startsWith('permission-denied')) return FALLBACK['permission-denied'];
  if (err.code === 'permission-denied') return FALLBACK['permission-denied'];
  return err.message || 'Unexpected error.';
}

/** Invoke a callable function; resolves to its data or rejects with ApiError. */
export async function callFn(name, data = {}) {
  try {
    const res = await httpsCallable(functions, name, { timeout: 60000 })(data);
    return res.data;
  } catch (e) {
    const code = String(e.code || 'internal').replace(/^functions\//, '');
    const message = code === 'internal' || !e.message || e.message === code.toUpperCase()
      ? (FALLBACK[code] || FALLBACK.internal)
      : e.message;
    throw new ApiError(code, message, e.details);
  }
}
