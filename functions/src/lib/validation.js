'use strict';
/**
 * Pure input validation. Every validator returns the cleaned value or throws a ValidationError
 * whose message is safe to show to users. Callables convert it to HttpsError('invalid-argument').
 */
const { isValidRole, MAX_ASSIGNED_COMPETITIONS, GRANTABLE_PERMISSIONS } = require('./roles');

class ValidationError extends Error {
  constructor(message, field) {
    super(message);
    this.name = 'ValidationError';
    this.field = field;
  }
}

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const FIRESTORE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function requireObject(data, field = 'request') {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new ValidationError('Invalid request payload.', field);
  }
  return data;
}

/** Trim, strip control characters, enforce length. */
function cleanString(value, field, { min = 0, max = 500, optional = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return '';
    throw new ValidationError(`${field} is required.`, field);
  }
  if (typeof value !== 'string') throw new ValidationError(`${field} must be text.`, field);
  const cleaned = value.replace(CONTROL_CHARS_RE, '').trim();
  if (!optional && cleaned.length === 0) throw new ValidationError(`${field} is required.`, field);
  if (cleaned.length < min) throw new ValidationError(`${field} must be at least ${min} characters.`, field);
  if (cleaned.length > max) throw new ValidationError(`${field} must be at most ${max} characters.`, field);
  return cleaned;
}

function validateEmail(value, field = 'email', { optional = false } = {}) {
  const v = cleanString(value, field, { max: 254, optional });
  if (!v && optional) return '';
  const lower = v.toLowerCase();
  if (!EMAIL_RE.test(lower)) throw new ValidationError(`${field} must be a valid email address.`, field);
  return lower;
}

/**
 * Nigerian phone numbers: accepts 080..., +23480..., 23480... (10-digit subscriber number
 * starting 7/8/9). Returns E.164 (+234XXXXXXXXXX).
 */
function validateNigerianPhone(value, field = 'phone') {
  const raw = cleanString(value, field, { max: 20 }).replace(/[\s()-]/g, '');
  let digits = raw.startsWith('+') ? raw.slice(1) : raw;
  if (!/^\d+$/.test(digits)) throw new ValidationError(`${field} must contain digits only.`, field);
  if (digits.startsWith('234')) digits = digits.slice(3);
  else if (digits.startsWith('0')) digits = digits.slice(1);
  if (!/^[789][01]\d{8}$/.test(digits)) {
    throw new ValidationError(`${field} must be a valid Nigerian mobile number.`, field);
  }
  return `+234${digits}`;
}

function validateRole(value, field = 'role') {
  if (!isValidRole(value)) throw new ValidationError(`${field} is not a valid role.`, field);
  return value;
}

function validateId(value, field = 'id') {
  if (typeof value !== 'string' || !FIRESTORE_ID_RE.test(value)) {
    throw new ValidationError(`${field} is not a valid identifier.`, field);
  }
  return value;
}

function validateIdList(value, field, { max = MAX_ASSIGNED_COMPETITIONS } = {}) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ValidationError(`${field} must be a list.`, field);
  const ids = [...new Set(value.map((v) => validateId(v, field)))];
  if (ids.length > max) throw new ValidationError(`${field} may contain at most ${max} items.`, field);
  return ids;
}

function validateExtraPermissions(value, field = 'extraPermissions') {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ValidationError(`${field} must be a list.`, field);
  for (const p of value) {
    if (!GRANTABLE_PERMISSIONS.includes(p)) {
      throw new ValidationError(`${field} contains a permission that cannot be granted: ${String(p).slice(0, 60)}`, field);
    }
  }
  return [...new Set(value)];
}

function validateEnum(value, allowed, field) {
  if (!allowed.includes(value)) throw new ValidationError(`${field} must be one of: ${allowed.join(', ')}.`, field);
  return value;
}

function validateBoolean(value, field) {
  if (typeof value !== 'boolean') throw new ValidationError(`${field} must be true or false.`, field);
  return value;
}

/** Integer in [min, max]. */
function validateInt(value, field, { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new ValidationError(`${field} must be a whole number.`, field);
  if (value < min || value > max) throw new ValidationError(`${field} must be between ${min} and ${max}.`, field);
  return value;
}

/** URL-safe slug: lowercase ASCII letters, digits, single hyphens. */
function slugify(text, maxLength = 80) {
  return String(text || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
}

/**
 * The authoritative vote price calculation (minor units, integers only).
 * amountMinor = voteQuantity × pricePerVoteMinor.
 */
function calculateAmountMinor(voteQuantity, pricePerVoteMinor) {
  validateInt(voteQuantity, 'voteQuantity', { min: 1 });
  validateInt(pricePerVoteMinor, 'pricePerVoteMinor', { min: 1 });
  const amount = voteQuantity * pricePerVoteMinor;
  if (!Number.isSafeInteger(amount)) throw new ValidationError('Amount is too large.', 'voteQuantity');
  return amount;
}

/** Bank transaction references are compared case-insensitively without spaces/punctuation. */
function normaliseBankReference(ref) {
  return String(ref || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

module.exports = {
  ValidationError,
  requireObject,
  cleanString,
  validateEmail,
  validateNigerianPhone,
  validateRole,
  validateId,
  validateIdList,
  validateExtraPermissions,
  validateEnum,
  validateBoolean,
  validateInt,
  slugify,
  calculateAmountMinor,
  normaliseBankReference,
};
