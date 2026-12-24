'use strict';
const { saltedHash } = require('./hash');

/**
 * Number of trusted proxies that append to X-Forwarded-For in front of the functions.
 * Cloud Functions (2nd gen) run on Cloud Run, whose Google Front End APPENDS the address it saw to
 * any X-Forwarded-For the client sent, so the trustworthy address is counted from the RIGHT:
 * 1 = called directly (default), 2 = behind one more proxy such as an external HTTPS load balancer.
 * Never read the leftmost entry (or Express's req.ip with `trust proxy` on): the client controls it,
 * so a bot could rotate it to escape the per-IP rate limit.
 */
function trustedHops() {
  const n = Number.parseInt(process.env.TRUSTED_PROXY_HOPS || '1', 10);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : 1;
}

/** Pick the client address from X-Forwarded-For, counting `hops` entries from the right. */
function clientIp(raw, hops = trustedHops()) {
  if (!raw) return '';
  const header = raw.headers ? raw.headers['x-forwarded-for'] : '';
  const list = String(Array.isArray(header) ? header.join(',') : header || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length) return list[Math.max(0, list.length - hops)].slice(0, 64);
  const socketIp = (raw.socket && raw.socket.remoteAddress) || (raw.connection && raw.connection.remoteAddress) || raw.ip || '';
  return String(socketIp).slice(0, 64);
}

/** Extract privacy-preserving request metadata for audit logs and rate limiting. */
function requestMeta(request) {
  const raw = request && request.rawRequest;
  const ip = clientIp(raw);
  const userAgent = raw && raw.headers ? String(raw.headers['user-agent'] || '').slice(0, 300) : '';
  return { ip, ipHash: ip ? saltedHash(ip) : null, userAgent };
}

module.exports = { requestMeta, clientIp, trustedHops };
