'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const v = require('../src/lib/validation');

test('emails are normalised and validated', () => {
  assert.equal(v.validateEmail('  Ada@Example.COM '), 'ada@example.com');
  for (const bad of ['', 'no-at', 'a@b', 'a b@c.com', 'a@-x.com', '<x>@y.com', 42]) {
    assert.throws(() => v.validateEmail(bad), v.ValidationError, String(bad));
  }
  assert.equal(v.validateEmail('', 'email', { optional: true }), '');
});

test('Nigerian phone numbers normalise to E.164', () => {
  assert.equal(v.validateNigerianPhone('08031234567'), '+2348031234567');
  assert.equal(v.validateNigerianPhone('+234 803 123 4567'), '+2348031234567');
  assert.equal(v.validateNigerianPhone('2349061234567'), '+2349061234567');
  assert.equal(v.validateNigerianPhone('0701-234-5678'), '+2347012345678');
  for (const bad of ['0803123456', '08031234567890', '06031234567', 'abc', '+1 415 555 0100']) {
    assert.throws(() => v.validateNigerianPhone(bad), v.ValidationError, bad);
  }
});

test('strings are trimmed, control characters stripped, lengths enforced', () => {
  assert.equal(v.cleanString('  hi\u0000 there ', 'f'), 'hi there');
  assert.throws(() => v.cleanString('a', 'f', { min: 2 }), /at least 2/);
  assert.throws(() => v.cleanString('x'.repeat(11), 'f', { max: 10 }), /at most 10/);
  assert.throws(() => v.cleanString(undefined, 'f'), /required/);
  assert.throws(() => v.cleanString('   ', 'f'), /required/);
  assert.throws(() => v.cleanString({}, 'f'), /must be text/);
});

test('ids and id lists', () => {
  assert.equal(v.validateId('abc_DEF-123'), 'abc_DEF-123');
  for (const bad of ['', 'a/b', '../x', 'a b', 'x'.repeat(129), null, 5]) assert.throws(() => v.validateId(bad));
  assert.deepEqual(v.validateIdList(['a', 'a', 'b'], 'ids'), ['a', 'b']);
  assert.deepEqual(v.validateIdList(undefined, 'ids'), []);
  assert.throws(() => v.validateIdList(Array.from({ length: 31 }, (_, i) => `c${i}`), 'ids'), /at most 30/);
  assert.throws(() => v.validateIdList('a', 'ids'), /must be a list/);
});

test('extra permissions only accept grantable values', () => {
  assert.deepEqual(v.validateExtraPermissions(['payments.verify', 'payments.verify']), ['payments.verify']);
  assert.throws(() => v.validateExtraPermissions(['admins.manage']), /cannot be granted/);
});

test('slugify produces URL-safe slugs', () => {
  assert.equal(v.slugify('Miss Delta 2027'), 'miss-delta-2027');
  assert.equal(v.slugify('  Ẹ̀kọ́ & Friends!! '), 'eko-and-friends');
  assert.equal(v.slugify('---'), '');
  assert.ok(v.slugify('a'.repeat(200)).length <= 80);
});

test('amount = voteQuantity × pricePerVote, integers only (minor units)', () => {
  assert.equal(v.calculateAmountMinor(10, 10000), 100000); // 10 votes × ₦100 = ₦1,000
  assert.equal(v.calculateAmountMinor(50, 10000), 500000);
  assert.equal(v.calculateAmountMinor(100, 10000), 1000000);
  assert.throws(() => v.calculateAmountMinor(0, 10000));
  assert.throws(() => v.calculateAmountMinor(1.5, 10000));
  assert.throws(() => v.calculateAmountMinor('10', 10000));
  assert.throws(() => v.calculateAmountMinor(Number.MAX_SAFE_INTEGER, 10000), /too large/);
});

test('bank references normalise for duplicate detection', () => {
  assert.equal(v.normaliseBankReference(' ft-2026/12 34ab '), 'FT20261234AB');
  assert.equal(v.normaliseBankReference('FT20261234AB'), v.normaliseBankReference('ft 2026-1234 ab'));
});

test('requireObject rejects non-objects', () => {
  for (const bad of [null, [], 'x', 3]) assert.throws(() => v.requireObject(bad));
  assert.deepEqual(v.requireObject({ a: 1 }), { a: 1 });
});
