'use strict';
/**
 * Shared Admin SDK context for operator scripts. Credentials come from Application Default Credentials
 * (`gcloud auth application-default login`) or GOOGLE_APPLICATION_CREDENTIALS pointing at a key file
 * OUTSIDE the repository. When FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST are set, the
 * scripts talk to the Emulator Suite instead.
 */
const { initializeApp, getApps } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const [k, inline] = a.slice(2).split('=');
    if (inline !== undefined) out[k] = inline;
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) { out[k] = argv[i + 1]; i += 1; } else out[k] = true;
  }
  return out;
}

function context(projectId) {
  if (!getApps().length) initializeApp(projectId ? { projectId } : undefined);
  return { db: getFirestore(), auth: getAuth(), FieldValue };
}

module.exports = { parseArgs, context };
