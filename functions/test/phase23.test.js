'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { votingPhase, isVotingOpen, graceEndsAt, nextLifecycleStatus } = require('../src/lib/time');
const { generatePaymentReference, normalisePaymentReference, REFERENCE_RE } = require('../src/lib/references');
const { parseCompetitionInput } = require('../src/lib/competitionService');
const { parseContestantInput, parseSocialLinks } = require('../src/lib/contestantService');
const { parseBankAccount } = require('../src/lib/bankAccountService');
const { parseCreateInput, parsePaymentInput } = require('../src/lib/votingService');
const { buildPublicContestant, competitionRanks } = require('../src/lib/projection');

const H = 3600_000;
const NOW = Date.UTC(2027, 0, 15, 12);
const comp = (o = {}) => ({ status: 'ACTIVE', isPublic: true, startDate: new Date(NOW - H), endDate: new Date(NOW + H), gracePeriodHours: 24, ...o });

test('voting phase is derived from server time and dates, not only the stored status', () => {
  assert.equal(votingPhase(comp(), NOW), 'OPEN');
  assert.equal(votingPhase(comp({ startDate: new Date(NOW + H), endDate: new Date(NOW + 2 * H) }), NOW), 'UPCOMING');
  assert.equal(votingPhase(comp({ endDate: new Date(NOW) }), NOW), 'CLOSED', 'deadline is exclusive');
  // A stale ACTIVE status after the deadline can never keep voting open.
  assert.equal(votingPhase(comp({ endDate: new Date(NOW - 1) }), NOW), 'CLOSED');
  assert.equal(votingPhase(comp({ status: 'SCHEDULED' }), NOW), 'OPEN');
  for (const s of ['DRAFT', 'CLOSED', 'COMPLETED', 'ARCHIVED']) assert.equal(votingPhase(comp({ status: s }), NOW), s);
  assert.equal(isVotingOpen(comp({ isPublic: false }), NOW), false);
  assert.equal(isVotingOpen(comp(), NOW), true);
  assert.equal(graceEndsAt(comp()), NOW + H + 24 * H);
});

test('lifecycle sweep transitions', () => {
  assert.equal(nextLifecycleStatus(comp({ status: 'SCHEDULED' }), NOW), 'ACTIVE');
  assert.equal(nextLifecycleStatus(comp(), NOW), null);
  assert.equal(nextLifecycleStatus(comp({ endDate: new Date(NOW - 1) }), NOW), 'CLOSED');
  assert.equal(nextLifecycleStatus(comp({ status: 'DRAFT' }), NOW), null);
  assert.equal(nextLifecycleStatus(comp({ status: 'ACTIVE', startDate: new Date(NOW + H), endDate: new Date(NOW + 2 * H) }), NOW), 'SCHEDULED');
});

test('payment references are well-formed, unambiguous and normalisable', () => {
  const seen = new Set();
  for (let i = 0; i < 2000; i += 1) {
    const r = generatePaymentReference();
    assert.match(r, REFERENCE_RE);
    assert.doesNotMatch(r.slice(3), /[01OIL U]/);
    seen.add(r);
  }
  assert.ok(seen.size > 1990);
  assert.equal(normalisePaymentReference(' va-7k2m 9qxd '), 'VA-7K2M-9QXD');
  assert.equal(normalisePaymentReference('VA7K2M9QXD'), 'VA-7K2M-9QXD');
  assert.equal(normalisePaymentReference('VA-7K2M-9QX0'), null);
  assert.equal(normalisePaymentReference('nope'), null);
});

test('competition input validation', () => {
  const base = { title: 'Miss Delta 2027', startDate: '2027-01-01T09:00:00Z', endDate: '2027-02-01T21:00:00Z', pricePerVoteMinor: 10000 };
  const c = parseCompetitionInput(base);
  assert.equal(c.slug, 'miss-delta-2027');
  assert.equal(c.minVoteQuantity, 1);
  assert.equal(c.maxVoteQuantity, 1000);
  assert.equal(c.resultVisibility, 'LIVE_LEADERBOARD');
  assert.ok(c.startDate instanceof Date);
  assert.throws(() => parseCompetitionInput({ ...base, endDate: base.startDate }), /after the start/);
  assert.throws(() => parseCompetitionInput({ ...base, endDate: '2029-01-01T00:00:00Z' }), /one year/);
  assert.throws(() => parseCompetitionInput({ ...base, pricePerVoteMinor: 99 }), /pricePerVoteMinor/);
  assert.throws(() => parseCompetitionInput({ ...base, pricePerVoteMinor: 100.5 }), /whole number/);
  assert.throws(() => parseCompetitionInput({ ...base, minVoteQuantity: 10, maxVoteQuantity: 5 }), /cannot exceed/);
  assert.throws(() => parseCompetitionInput({ ...base, resultVisibility: 'PUBLIC' }), /resultVisibility/);
  assert.throws(() => parseCompetitionInput({ ...base, slug: 'admin' }), /reserved/);
  assert.throws(() => parseCompetitionInput({ ...base, startDate: 'soon' }), /valid date/);
  // partial update checks cross-field rules against the stored record
  assert.throws(() => parseCompetitionInput({ endDate: '2026-12-01T00:00:00Z' }, { partial: true, existing: { startDate: new Date('2027-01-01') } }), /after the start/);
  assert.deepEqual(Object.keys(parseCompetitionInput({ title: 'New name' }, { partial: true })), ['title']);
});

test('contestant input validation and social links', () => {
  const c = parseContestantInput({ fullName: '  Ada Obi ', contestantNumber: 7, socialLinks: { instagram: 'instagram.com/ada' } });
  assert.equal(c.fullName, 'Ada Obi');
  assert.equal(c.fullNameLower, 'ada obi');
  assert.equal(c.socialLinks.instagram, 'https://instagram.com/ada');
  assert.throws(() => parseContestantInput({ fullName: 'A', contestantNumber: 1 }), /fullName/);
  assert.throws(() => parseContestantInput({ fullName: 'Ada', contestantNumber: 0 }), /contestantNumber/);
  assert.throws(() => parseSocialLinks({ website: 'javascript:alert(1)' }), /valid URL|http/);
  assert.deepEqual(parseSocialLinks({ unknown: 'x', x: '' }), {});
});

test('bank account validation (NUBAN)', () => {
  const a = parseBankAccount({ bankName: 'Zenith Bank', accountName: 'VoteArena Ltd', accountNumber: '01234 56789' });
  assert.equal(a.accountNumber, '0123456789');
  assert.equal(a.scope, 'PLATFORM');
  assert.throws(() => parseBankAccount({ bankName: 'Zenith', accountName: 'VoteArena', accountNumber: '12345' }), /10-digit/);
});

test('voting submission input: consent, honeypot, quantity, phone', () => {
  const base = { competitionId: 'c1', contestantId: 'k1', voteQuantity: 10, consent: true, voter: { fullName: 'Tunde Bello', phone: '08031234567' } };
  const p = parseCreateInput(base);
  assert.equal(p.voter.phone, '+2348031234567');
  assert.equal(p.voter.email, '');
  assert.equal('amountMinor' in p, false, 'client amounts are discarded');
  assert.throws(() => parseCreateInput({ ...base, consent: false }), /terms/);
  assert.throws(() => parseCreateInput({ ...base, website: 'spam' }), /Invalid/);
  assert.throws(() => parseCreateInput({ ...base, voteQuantity: 2.5 }), /whole number/);
  assert.throws(() => parseCreateInput({ ...base, voter: { fullName: 'T', phone: '0803' } }));
  const pay = parsePaymentInput({ submissionId: 's1', bankTransactionReference: 'ft-2026 12 34ab' });
  assert.equal(pay.normalized, 'FT20261234AB');
  assert.throws(() => parsePaymentInput({ submissionId: 's1', bankTransactionReference: '--' }), /at least 4|exactly/);
});

test('public projection obeys every visibility mode', () => {
  const FieldValue = { serverTimestamp: () => 'TS' };
  const k = { competitionId: 'c1', contestantNumber: 3, fullName: 'Ada', slug: 'ada', status: 'ACTIVE', approvedVoteTotal: 42 };
  const mk = (resultVisibility, extra = {}) => buildPublicContestant('k1', { ...k, ...extra }, { slug: 's', title: 'T', isPublic: true, resultVisibility }, 2, FieldValue);
  assert.equal(mk('LIVE_LEADERBOARD').voteTotal, 42);
  assert.equal(mk('LIVE_LEADERBOARD').rank, 2);
  assert.equal(mk('LIVE_COUNTS').voteTotal, 42);
  assert.equal('rank' in mk('LIVE_COUNTS'), false);
  assert.equal('rank' in mk('COUNTS_ONLY'), false);
  const hidden = mk('HIDDEN');
  assert.equal('voteTotal' in hidden, false);
  assert.equal('rank' in hidden, false);
  assert.equal(mk('LIVE_COUNTS', { status: 'INACTIVE' }).isPublic, false);
  assert.equal(buildPublicContestant('k1', k, { isPublic: false, resultVisibility: 'HIDDEN' }, null, FieldValue).isPublic, false);
});

test('competition ranking: ties share a rank, next rank skips', () => {
  assert.deepEqual(competitionRanks([50, 30, 30, 10]), [1, 2, 2, 4]);
  assert.deepEqual(competitionRanks([0, 0, 0]), [1, 1, 1]);
  assert.deepEqual(competitionRanks([]), []);
});
