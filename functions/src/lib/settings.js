'use strict';
const { COLLECTIONS, SETTINGS_DOCS, DEFAULT_GLOBAL_SETTINGS, DEFAULT_PUBLIC_SETTINGS } = require('./schema');

function mergeGlobal(data) {
  const d = data || {};
  return {
    ...DEFAULT_GLOBAL_SETTINGS,
    ...d,
    security: { ...DEFAULT_GLOBAL_SETTINGS.security, ...(d.security || {}) },
  };
}

async function getGlobalSettings(db, tx = null) {
  const ref = db.collection(COLLECTIONS.PLATFORM_SETTINGS).doc(SETTINGS_DOCS.GLOBAL);
  const snap = tx ? await tx.get(ref) : await ref.get();
  return mergeGlobal(snap.exists ? snap.data() : null);
}

async function getPublicSettings(db) {
  const snap = await db.collection(COLLECTIONS.PLATFORM_SETTINGS).doc(SETTINGS_DOCS.PUBLIC).get();
  return { ...DEFAULT_PUBLIC_SETTINGS, ...(snap.exists ? snap.data() : {}) };
}

module.exports = { mergeGlobal, getGlobalSettings, getPublicSettings };
