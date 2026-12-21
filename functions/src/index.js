'use strict';
/**
 * VoteArena Cloud Functions entry point.
 * Phase 1: administrator role system and platform settings.
 */
const admins = require('./callable/admins');
const settings = require('./callable/settings');

exports.adminGetSelf = admins.adminGetSelf;
exports.adminCreate = admins.adminCreate;
exports.adminUpdate = admins.adminUpdate;
exports.adminSetStatus = admins.adminSetStatus;
exports.adminGeneratePasswordLink = admins.adminGeneratePasswordLink;
exports.settingsUpdate = settings.settingsUpdate;
