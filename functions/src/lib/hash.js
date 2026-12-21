'use strict';
const crypto = require('node:crypto');
const { config } = require('./config');

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

/** Salted, one-way hash for identifiers we must correlate but should not store raw (IPs). */
function saltedHash(value) {
  return sha256(`${config.hashSalt}:${value}`);
}

module.exports = { sha256, saltedHash };
