'use strict';
const { initializeApp, getApps } = require('firebase-admin/app');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const { getStorage } = require('firebase-admin/storage');

if (getApps().length === 0) initializeApp();

const db = getFirestore();
const auth = getAuth();
const storage = getStorage();

module.exports = { db, auth, storage, FieldValue, Timestamp };
