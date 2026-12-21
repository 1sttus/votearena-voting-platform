'use strict';
const { saltedHash } = require('./hash');

/** Extract privacy-preserving request metadata for audit logs and rate limiting. */
function requestMeta(request) {
  const raw = request && request.rawRequest;
  const ip = raw ? (raw.ip || (raw.headers && String(raw.headers['x-forwarded-for'] || '').split(',')[0].trim()) || '') : '';
  const userAgent = raw && raw.headers ? String(raw.headers['user-agent'] || '').slice(0, 300) : '';
  return { ip, ipHash: ip ? saltedHash(ip) : null, userAgent };
}

module.exports = { requestMeta };
