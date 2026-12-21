'use strict';
const { db, storage, FieldValue } = require('../lib/firebase');
const { publicCallable } = require('../lib/callable');
const svc = require('../lib/votingService');

const deps = { db, storage, FieldValue };

/** Step 1 — reserve a payment reference and get bank details. */
const votingCreateSubmission = publicCallable({ name: 'vote-create', perUser: 15, perIp: 60 }, async (data, ctx) =>
  svc.createSubmission(deps, { uid: ctx.uid, data }));

/** Step 2 — submit the bank transaction reference (and optional receipt). */
const votingSubmitPayment = publicCallable({ name: 'vote-pay', perUser: 20, perIp: 60 }, async (data, ctx) =>
  svc.submitPayment(deps, { uid: ctx.uid, data }));

/** Status lookup by payment reference + phone number. Tight limits deter enumeration. */
const votingLookupStatus = publicCallable({ name: 'vote-lookup', perUser: 20, perIp: 30 }, async (data) =>
  svc.lookupStatus(deps, data));

module.exports = { votingCreateSubmission, votingSubmitPayment, votingLookupStatus };
