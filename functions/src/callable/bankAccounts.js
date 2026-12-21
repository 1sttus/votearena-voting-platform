'use strict';
const { db, FieldValue } = require('../lib/firebase');
const { adminCallable } = require('../lib/callable');
const { PERMISSIONS } = require('../lib/roles');
const v = require('../lib/validation');
const svc = require('../lib/bankAccountService');

const deps = { db, FieldValue };

const bankAccountCreate = adminCallable({ permission: PERMISSIONS.BANK_ACCOUNTS_MANAGE }, async (data, ctx, meta) => ({
  bankAccountId: await svc.createBankAccount(deps, ctx, data, meta),
}));

const bankAccountUpdate = adminCallable({ permission: PERMISSIONS.BANK_ACCOUNTS_MANAGE }, async (data, ctx, meta) => {
  const id = v.validateId(data.bankAccountId, 'bankAccountId');
  const { bankAccountId: _ignored, ...changes } = data;
  await svc.updateBankAccount(deps, ctx, id, changes, meta);
  return { bankAccountId: id };
});

const bankAccountSetStatus = adminCallable({ permission: PERMISSIONS.BANK_ACCOUNTS_MANAGE }, async (data, ctx, meta) => {
  const id = v.validateId(data.bankAccountId, 'bankAccountId');
  await svc.setBankAccountStatus(deps, ctx, id, data.status, meta);
  return { bankAccountId: id, status: data.status };
});

module.exports = { bankAccountCreate, bankAccountUpdate, bankAccountSetStatus };
