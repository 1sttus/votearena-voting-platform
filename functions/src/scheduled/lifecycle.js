'use strict';
const { onSchedule } = require('firebase-functions/v2/scheduler');
const logger = require('firebase-functions/logger');
const { db, FieldValue } = require('../lib/firebase');
const { config } = require('../lib/config');
const { syncLifecycle } = require('../lib/competitionService');

/**
 * Every 5 minutes: move published competitions SCHEDULED → ACTIVE → CLOSED by server time.
 * Voting acceptance never depends on this sweep (it checks dates directly); the sweep keeps the stored
 * status, listings and dashboards accurate.
 */
const competitionLifecycleSweep = onSchedule({ schedule: 'every 5 minutes', region: config.region, timeoutSeconds: 120 }, async () => {
  const changed = await syncLifecycle({ db, FieldValue });
  if (changed) logger.info('competition lifecycle updated', { changed });
});

module.exports = { competitionLifecycleSweep };
