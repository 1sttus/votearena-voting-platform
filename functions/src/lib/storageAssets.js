'use strict';
/**
 * Validates files that admins/voters uploaded directly to Cloud Storage (Storage rules already restrict
 * who may write where, the type and the size) before their paths are recorded in Firestore.
 */
const { fail } = require('./errors');

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const RECEIPT_TYPES = [...IMAGE_TYPES, 'application/pdf'];
const SAFE_PATH = /^[A-Za-z0-9/_.-]{1,300}$/;

/** Public URL for an object that Storage rules make publicly readable. */
function publicUrl(bucketName, path) {
  const emu = process.env.FIREBASE_STORAGE_EMULATOR_HOST;
  const base = emu ? `http://${emu}` : 'https://firebasestorage.googleapis.com';
  return `${base}/v0/b/${bucketName}/o/${encodeURIComponent(path)}?alt=media`;
}

/**
 * @param {import('firebase-admin/storage').Storage} storage
 * @param {string} path object path supplied by the client
 * @param {string} prefix required prefix, e.g. "contestants/<cid>/<kid>/"
 * @param {{types?: string[], maxBytes?: number, field?: string}} opts
 * @returns {Promise<{path: string, url: string, contentType: string, size: number}>}
 */
async function validateUploadedFile(storage, path, prefix, { types = IMAGE_TYPES, maxBytes = 5 * 1024 * 1024, field = 'file' } = {}) {
  if (typeof path !== 'string' || !SAFE_PATH.test(path) || path.includes('..') || !path.startsWith(prefix)) {
    throw fail.invalid(`${field} is not a valid upload for this record.`, { field });
  }
  const bucket = storage.bucket();
  const file = bucket.file(path);
  const [exists] = await file.exists();
  if (!exists) throw fail.invalid(`${field} upload was not found. Please upload it again.`, { field });
  const [meta] = await file.getMetadata();
  const size = Number(meta.size);
  if (!types.includes(meta.contentType) || !(size > 0) || size > maxBytes) {
    throw fail.invalid(`${field} must be ${types.join(', ')} up to ${Math.round(maxBytes / 1048576)} MB.`, { field });
  }
  return { path, url: publicUrl(bucket.name, path), contentType: meta.contentType, size };
}

/** Best-effort removal of a replaced file (never fails the caller). */
async function deleteQuietly(storage, path) {
  if (!path) return;
  try { await storage.bucket().file(path).delete({ ignoreNotFound: true }); } catch { /* ignore */ }
}

module.exports = { IMAGE_TYPES, RECEIPT_TYPES, publicUrl, validateUploadedFile, deleteQuietly };
