/**
 * Upload a file to Cloud Storage with progress. Storage security rules decide who may write where;
 * the callable that receives the path re-validates the object (location, type, size) server-side.
 */
import { storage } from './firebase.js';
import { storageRef, uploadBytesResumable } from '../../vendor/firebase.js';

export function uploadFile(path, blob, { onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const task = uploadBytesResumable(storageRef(storage, path), blob, { contentType: blob.type });
    task.on('state_changed',
      (snap) => onProgress && onProgress(snap.totalBytes ? snap.bytesTransferred / snap.totalBytes : 0),
      (err) => reject(new Error(err.code === 'storage/unauthorized'
        ? 'Upload refused. Check the file type and size, and that you are allowed to upload here.'
        : 'Upload failed. Check your connection and try again.')),
      () => resolve(path));
  });
}
