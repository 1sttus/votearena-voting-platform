'use strict';
const { onSchedule } = require('firebase-functions/v2/scheduler');
const logger = require('firebase-functions/logger');
const { db, FieldValue } = require('../lib/firebase');
const { config } = require('../lib/config');
const { COLLECTIONS, COMPETITION_STATUS: CS } = require('../lib/schema');
const { syncLifecycle } = require('../lib/competitionService');
const { expireOverdueSubmissions, reconcileCompetition } = require('../lib/paymentService');

/**
 * Every 5 minutes: move published competitions SCHEDULED → ACTIVE → CLOSED by server time, and expire
 * vote requests whose payment deadline passed without proof. Voting acceptance never depends on this
 * sweep (it checks dates directly); the sweep keeps stored statuses, listings and dashboards accurate.
 */
const competitionLifecycleSweep = onSchedule({ schedule: 'every 5 minutes', region: config.region, timeoutSeconds: 120 }, async () => {
  const changed = await syncLifecycle({ db, FieldValue });
  const expired = await expireOverdueSubmissions({ db, FieldValue });
  if (changed || expired) logger.info('lifecycle sweep', { changed, expired });
});

/** Daily: verify every live competition's ledger against its aggregates; mismatches are logged as errors and audited. */
const voteLedgerReconciliation = onSchedule({ schedule: 'every day 03:17', timeZone: 'Africa/Lagos', region: config.region, timeoutSeconds: 540 }, async () => {
  const snap = await db.collection(COLLECTIONS.COMPETITIONS).where('status', 'in', [CS.ACTIVE, CS.CLOSED]).get();
  let failed = 0;
  for (const d of snap.docs) {
    const r = await reconcileCompetition({ db, FieldValue }, null, d.id, { source: 'scheduled' });
    if (!r.ok) failed += 1;
  }
  logger.info('vote ledger reconciliation finished', { competitions: snap.size, failed });
});

module.exports = { competitionLifecycleSweep, voteLedgerReconciliation };
