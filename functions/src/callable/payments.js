'use strict';
const { db, FieldValue } = require('../lib/firebase');
const { adminCallable } = require('../lib/callable');
const { PERMISSIONS } = require('../lib/roles');
const v = require('../lib/validation');
const svc = require('../lib/paymentService');

const deps = { db, FieldValue };

// The permission here is the coarse gate; each service call re-checks it against the submission's or
// contestant's competition (ctx.assert) inside its transaction.
const paymentApprove = adminCallable({ permission: PERMISSIONS.PAYMENTS_VERIFY }, (data, ctx, meta) => svc.approvePayment(deps, ctx, data, meta));
const paymentReject = adminCallable({ permission: PERMISSIONS.PAYMENTS_VERIFY }, (data, ctx, meta) => svc.rejectPayment(deps, ctx, data, meta));
const paymentFlag = adminCallable({ permission: PERMISSIONS.PAYMENTS_VERIFY }, (data, ctx, meta) => svc.flagPayment(deps, ctx, data, meta));
const paymentReverse = adminCallable({ permission: PERMISSIONS.VOTES_ADJUST }, (data, ctx, meta) => svc.reversePayment(deps, ctx, data, meta));
const voteAdjust = adminCallable({ permission: PERMISSIONS.VOTES_ADJUST }, (data, ctx, meta) => svc.adjustVotes(deps, ctx, data, meta));
const voteReconcile = adminCallable({ permission: PERMISSIONS.REPORTS_COMPETITION }, (data, ctx, meta) =>
  svc.reconcileCompetition(deps, ctx, v.validateId(data.competitionId, 'competitionId'), meta));

module.exports = { paymentApprove, paymentReject, paymentFlag, paymentReverse, voteAdjust, voteReconcile };
