'use strict';
const { db, storage, FieldValue } = require('../lib/firebase');
const { adminCallable } = require('../lib/callable');
const { PERMISSIONS } = require('../lib/roles');
const v = require('../lib/validation');
const svc = require('../lib/contestantService');

const deps = { db, storage, FieldValue };

// Competition scope is checked inside the service (ctx.assert with the contestant's competitionId).
const contestantCreate = adminCallable({ permission: PERMISSIONS.CONTESTANTS_MANAGE }, async (data, ctx, meta) => {
  const contestantId = await svc.createContestant(deps, ctx, data, meta);
  return { contestantId };
});

const contestantUpdate = adminCallable({ permission: PERMISSIONS.CONTESTANTS_MANAGE }, async (data, ctx, meta) => {
  const contestantId = v.validateId(data.contestantId, 'contestantId');
  const { contestantId: _a, competitionId: _b, ...changes } = data; // competition cannot be changed
  await svc.updateContestant(deps, ctx, contestantId, changes, meta);
  return { contestantId };
});

const contestantSetStatus = adminCallable({ permission: PERMISSIONS.CONTESTANTS_MANAGE }, async (data, ctx, meta) => {
  const contestantId = v.validateId(data.contestantId, 'contestantId');
  await svc.setContestantStatus(deps, ctx, contestantId, data.status, meta);
  return { contestantId, status: data.status };
});

const contestantDelete = adminCallable({ permission: PERMISSIONS.CONTESTANTS_MANAGE }, async (data, ctx, meta) => {
  const contestantId = v.validateId(data.contestantId, 'contestantId');
  await svc.deleteContestant(deps, ctx, contestantId, meta);
  return { contestantId, deleted: true };
});

module.exports = { contestantCreate, contestantUpdate, contestantSetStatus, contestantDelete };
