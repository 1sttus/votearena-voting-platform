'use strict';
const { HttpsError } = require('firebase-functions/v2/https');

/** Thin helpers so error codes/messages stay consistent and never leak internals. */
const fail = {
  unauthenticated: (msg = 'Sign in required.') => new HttpsError('unauthenticated', msg),
  denied: (msg = 'You do not have permission to perform this action.') => new HttpsError('permission-denied', msg),
  invalid: (msg, details) => new HttpsError('invalid-argument', msg, details),
  notFound: (msg = 'Not found.') => new HttpsError('not-found', msg),
  exists: (msg, details) => new HttpsError('already-exists', msg, details),
  precondition: (msg, details) => new HttpsError('failed-precondition', msg, details),
  rateLimited: (msg = 'Too many requests. Please wait and try again.') => new HttpsError('resource-exhausted', msg),
  internal: (msg = 'An unexpected error occurred.') => new HttpsError('internal', msg),
};

module.exports = { fail, HttpsError };
