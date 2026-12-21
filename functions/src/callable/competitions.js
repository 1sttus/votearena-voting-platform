'use strict';
const { db, storage, FieldValue } = require('../lib/firebase');
const { adminCallable } = require('../lib/callable');
const { PERMISSIONS } = require('../lib/roles');
const v = require('../lib/validation');
const svc = require('../lib/competitionService');
const { resolveBankAccount } = require('../lib/bankAccountService');

const deps = { db, storage, FieldValue };

const competitionCreate = adminCallable({ permission: PERMISSIONS.COMPETITIONS_CREATE }, async (data, ctx, meta) => {
  const competitionId = await svc.createCompetition(deps, ctx, data, meta);
  return { competitionId };
});

const competitionUpdate = adminCallable({}, async (data, ctx, meta) => {
  const competitionId = v.validateId(data.competitionId, 'competitionId');
  ctx.assert(PERMISSIONS.COMPETITIONS_UPDATE, competitionId);
  const { competitionId: _ignored, ...changes } = data;
  await svc.updateCompetition(deps, ctx, competitionId, changes, meta);
  return { competitionId };
});

const competitionSetStatus = adminCallable({}, async (data, ctx, meta) => {
  const competitionId = v.validateId(data.competitionId, 'competitionId');
  const action = v.validateEnum(data.action, Object.keys(svc.ACTION_PERMISSION), 'action');
  const result = await svc.changeCompetitionStatus(deps, ctx, competitionId, action, {
    meta, bankAccountResolvable: async (c) => Boolean(await resolveBankAccount(db, c)),
  });
  return { competitionId, ...result };
});

const competitionDelete = adminCallable({ permission: PERMISSIONS.COMPETITIONS_ARCHIVE }, async (data, ctx, meta) => {
  const competitionId = v.validateId(data.competitionId, 'competitionId');
  await svc.deleteCompetition(deps, ctx, competitionId, meta);
  return { competitionId, deleted: true };
});

module.exports = { competitionCreate, competitionUpdate, competitionSetStatus, competitionDelete };
