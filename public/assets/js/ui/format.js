/**
 * Formatting and domain helpers shared by the admin dashboard and the public site.
 * Money is always integer kobo (minor units); the server is the source of truth for every amount.
 */
import { html } from './dom.js';

const nairaFmt = new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', minimumFractionDigits: 0, maximumFractionDigits: 2 });
export const naira = (minor) => nairaFmt.format((Number(minor) || 0) / 100);
export const number = (n) => (Number(n) || 0).toLocaleString('en-NG');

export function toDate(v) {
  if (!v) return null;
  if (typeof v.toDate === 'function') return v.toDate();
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}
const dayFmt = new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium' });
export const formatDate = (v) => { const d = toDate(v); return d ? dayFmt.format(d) : '—'; };

/** Value for <input type="datetime-local"> in the browser's time zone. */
export function toLocalInput(v) {
  const d = toDate(v);
  if (!d) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Display phase of a competition — mirrors functions/src/lib/time.js votingPhase(). Display only: the
 * server re-checks the voting window on every submission using its own clock.
 */
export function competitionPhase(c, now = Date.now()) {
  if (!c) return 'DRAFT';
  if (['DRAFT', 'ARCHIVED', 'COMPLETED', 'CLOSED'].includes(c.status)) return c.status;
  const start = toDate(c.startDate)?.getTime() ?? Infinity;
  const end = toDate(c.endDate)?.getTime() ?? 0;
  if (now < start) return 'UPCOMING';
  if (now < end) return 'OPEN';
  return 'CLOSED';
}

export const PHASE_LABEL = {
  DRAFT: 'Draft', UPCOMING: 'Upcoming', OPEN: 'Voting open', CLOSED: 'Voting closed', COMPLETED: 'Completed', ARCHIVED: 'Archived',
};
const PHASE_BADGE = {
  DRAFT: 'va-badge-muted', UPCOMING: 'va-badge-navy', OPEN: 'va-badge-emerald', CLOSED: 'va-badge-gold', COMPLETED: 'va-badge-navy', ARCHIVED: 'va-badge-muted',
};
export const phaseBadge = (c) => {
  const p = competitionPhase(c);
  return html`<span class="va-badge va-badge-dot ${PHASE_BADGE[p]}">${PHASE_LABEL[p]}</span>`;
};

export const STATUS_LABEL = {
  DRAFT: 'Draft', SCHEDULED: 'Scheduled', ACTIVE: 'Active', CLOSED: 'Closed', COMPLETED: 'Completed', ARCHIVED: 'Archived',
};

export const SUBMISSION_LABEL = {
  AWAITING_PAYMENT: 'Awaiting payment', PENDING: 'Pending verification', FLAGGED: 'Flagged', APPROVED: 'Approved',
  REJECTED: 'Rejected', EXPIRED: 'Expired', CANCELLED: 'Cancelled', REVERSED: 'Reversed',
};
const SUBMISSION_BADGE = {
  AWAITING_PAYMENT: 'va-badge-muted', PENDING: 'va-badge-gold', FLAGGED: 'va-badge-danger', APPROVED: 'va-badge-emerald',
  REJECTED: 'va-badge-danger', EXPIRED: 'va-badge-muted', CANCELLED: 'va-badge-muted', REVERSED: 'va-badge-danger',
};
export const submissionBadge = (status) => html`<span class="va-badge va-badge-dot ${SUBMISSION_BADGE[status] || 'va-badge-muted'}">${SUBMISSION_LABEL[status] || status}</span>`;

export const VISIBILITY_LABEL = {
  LIVE_LEADERBOARD: 'Live leaderboard (totals and ranks)',
  LIVE_COUNTS: 'Live vote totals, no ranking',
  COUNTS_ONLY: 'Vote totals only',
  HIDDEN: 'Hidden until results are announced',
};

/** "3d 04h 12m" style countdown pieces. */
export function countdownParts(targetMs, now = Date.now()) {
  let s = Math.max(0, Math.floor((targetMs - now) / 1000));
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  return { d, h, m, s, done: targetMs <= now };
}

/**
 * Downscale an image in the browser before upload (keeps Storage and bandwidth small, strips EXIF).
 * Returns a WebP blob (JPEG where WebP encoding is unavailable).
 */
export async function compressImage(file, { maxSize = 1600, quality = 0.85 } = {}) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Choose a JPG, PNG or WebP image.');
  if (file.size > 20 * 1024 * 1024) throw new Error('That image is too large (max 20 MB before compression).');
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const toBlob = (type) => new Promise((res) => canvas.toBlob(res, type, quality));
  let blob = await toBlob('image/webp');
  if (!blob || blob.type !== 'image/webp') blob = await toBlob('image/jpeg');
  if (!blob) throw new Error('Could not process that image.');
  if (blob.size > 5 * 1024 * 1024) throw new Error('Image is still larger than 5 MB after compression.');
  return blob;
}
export const extensionFor = (type) => ({ 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' }[type] || 'bin');

/** Escape-safe external link (http/https only). */
export function safeUrl(u) {
  try {
    const url = new URL(u);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}

export const SOCIAL_META = {
  instagram: { label: 'Instagram', icon: 'camera' },
  facebook: { label: 'Facebook', icon: 'at-sign' },
  x: { label: 'X', icon: 'at-sign' },
  tiktok: { label: 'TikTok', icon: 'music-2' },
  youtube: { label: 'YouTube', icon: 'video' },
  website: { label: 'Website', icon: 'globe' },
};
