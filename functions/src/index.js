'use strict';
/**
 * VoteArena Cloud Functions entry point.
 * Phase 1: administrator role system and platform settings.
 * Phase 2: competitions, contestants, bank accounts.
 * Phase 3: public voting submissions and status lookup.
 * Phase 4: payment verification, vote ledger, reversals, adjustments and reconciliation.
 */
const admins = require('./callable/admins');
const settings = require('./callable/settings');
const competitions = require('./callable/competitions');
const contestants = require('./callable/contestants');
const bankAccounts = require('./callable/bankAccounts');
const voting = require('./callable/voting');
const payments = require('./callable/payments');
const lifecycle = require('./scheduled/lifecycle');

Object.assign(exports, admins, settings, competitions, contestants, bankAccounts, voting, payments, lifecycle);
