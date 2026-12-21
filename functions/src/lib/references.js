'use strict';
const crypto = require('node:crypto');

// Crockford-style alphabet without 0/O, 1/I/L, U — easy to read aloud and type into a bank narration.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

function randomChars(n) {
  const bytes = crypto.randomBytes(n);
  let out = '';
  for (let i = 0; i < n; i += 1) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

/** Payment reference like "VA-7K2M-9QXD" (30^8 ≈ 6.6e11 combinations; uniqueness enforced by a lock doc). */
function generatePaymentReference() {
  return `VA-${randomChars(4)}-${randomChars(4)}`;
}

const REFERENCE_RE = /^VA-[2-9A-HJKMNP-TV-Z]{4}-[2-9A-HJKMNP-TV-Z]{4}$/;

function normalisePaymentReference(value) {
  const v = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (v.length !== 10 || !v.startsWith('VA')) return null;
  const ref = `VA-${v.slice(2, 6)}-${v.slice(6, 10)}`;
  return REFERENCE_RE.test(ref) ? ref : null;
}

module.exports = { generatePaymentReference, normalisePaymentReference, REFERENCE_RE, ALPHABET };
