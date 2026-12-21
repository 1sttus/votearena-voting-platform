'use strict';
/**
 * Authoritative competition timing. All voting decisions use server time (Date.now() in Cloud Functions);
 * browser countdowns are display only.
 */
const { COMPETITION_STATUS: S } = require('./schema');

const HOUR = 3600_000;

function toMillis(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v;
  if (v instanceof Date) return v.getTime();
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v.toDate === 'function') return v.toDate().getTime();
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

/**
 * Effective phase of a competition at `now`:
 *  DRAFT | UPCOMING | OPEN | CLOSED | COMPLETED | ARCHIVED
 * SCHEDULED/ACTIVE competitions are classified purely by their dates, so a stale `status` field (between
 * lifecycle sweeps) can never open or extend voting.
 */
function votingPhase(competition, now = Date.now()) {
  const status = competition.status;
  if (status === S.DRAFT) return 'DRAFT';
  if (status === S.ARCHIVED) return 'ARCHIVED';
  if (status === S.COMPLETED) return 'COMPLETED';
  if (status === S.CLOSED) return 'CLOSED';
  const start = toMillis(competition.startDate);
  const end = toMillis(competition.endDate);
  if (start === null || end === null) return 'DRAFT';
  if (now < start) return 'UPCOMING';
  if (now < end) return 'OPEN';
  return 'CLOSED';
}

function isVotingOpen(competition, now = Date.now()) {
  return competition.isPublic === true && votingPhase(competition, now) === 'OPEN';
}

/** End of the verification grace period (end date + gracePeriodHours). */
function graceEndsAt(competition) {
  const end = toMillis(competition.endDate);
  return end === null ? null : end + (Number(competition.gracePeriodHours) || 0) * HOUR;
}

/** Status a lifecycle sweep should move a published competition to, or null if unchanged. */
function nextLifecycleStatus(competition, now = Date.now()) {
  if (![S.SCHEDULED, S.ACTIVE].includes(competition.status)) return null;
  const phase = votingPhase(competition, now);
  if (phase === 'OPEN' && competition.status !== S.ACTIVE) return S.ACTIVE;
  if (phase === 'CLOSED') return S.CLOSED;
  if (phase === 'UPCOMING' && competition.status !== S.SCHEDULED) return S.SCHEDULED;
  return null;
}

module.exports = { HOUR, toMillis, votingPhase, isVotingOpen, graceEndsAt, nextLifecycleStatus };
