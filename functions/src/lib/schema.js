'use strict';
/** Collection names and enumerations shared by all functions. See docs/ARCHITECTURE.md §2. */

const COLLECTIONS = Object.freeze({
  COMPETITIONS: 'competitions',
  CONTESTANTS: 'contestants',
  PUBLIC_CONTESTANTS: 'public_contestants',
  VOTING_SUBMISSIONS: 'voting_submissions',
  TRANSACTIONS: 'transactions',
  VOTE_RECORDS: 'vote_records',
  BANK_ACCOUNTS: 'bank_accounts',
  ADMINS: 'admins',
  AUDIT_LOGS: 'audit_logs',
  NOTIFICATIONS: 'notifications',
  PLATFORM_SETTINGS: 'platform_settings',
  UNIQUE_KEYS: 'unique_keys',
  RATE_LIMITS: 'rate_limits',
  COMPETITION_STATS: 'competition_stats',
});

const SETTINGS_DOCS = Object.freeze({ PUBLIC: 'public', GLOBAL: 'global' });

const ADMIN_STATUS = Object.freeze({ ACTIVE: 'ACTIVE', SUSPENDED: 'SUSPENDED' });

const COMPETITION_STATUS = Object.freeze({
  DRAFT: 'DRAFT', SCHEDULED: 'SCHEDULED', ACTIVE: 'ACTIVE', CLOSED: 'CLOSED',
  COMPLETED: 'COMPLETED', ARCHIVED: 'ARCHIVED',
});

const RESULT_VISIBILITY = Object.freeze({
  LIVE_COUNTS: 'LIVE_COUNTS', LIVE_LEADERBOARD: 'LIVE_LEADERBOARD',
  COUNTS_ONLY: 'COUNTS_ONLY', HIDDEN: 'HIDDEN',
});

const CONTESTANT_STATUS = Object.freeze({ ACTIVE: 'ACTIVE', INACTIVE: 'INACTIVE', ARCHIVED: 'ARCHIVED' });

const SUBMISSION_STATUS = Object.freeze({
  AWAITING_PAYMENT: 'AWAITING_PAYMENT', PENDING: 'PENDING', APPROVED: 'APPROVED',
  REJECTED: 'REJECTED', FLAGGED: 'FLAGGED', CANCELLED: 'CANCELLED',
  EXPIRED: 'EXPIRED', // no payment proof before the deadline
  REVERSED: 'REVERSED', // approved, then reversed by an audited ledger entry
});

const TRANSACTION_STATUS = Object.freeze({ CONFIRMED: 'CONFIRMED', REVERSED: 'REVERSED' });

const VOTE_ACTION = Object.freeze({
  PAYMENT_APPROVAL: 'PAYMENT_APPROVAL', ADJUSTMENT: 'ADJUSTMENT', REVERSAL: 'REVERSAL',
});

const BANK_ACCOUNT_MODE = Object.freeze({ PLATFORM: 'PLATFORM', PER_COMPETITION: 'PER_COMPETITION' });

const NOTIFICATION_CHANNEL = Object.freeze({ IN_APP: 'IN_APP', EMAIL: 'EMAIL', SMS: 'SMS', WHATSAPP: 'WHATSAPP' });

const DEFAULT_PUBLIC_SETTINGS = Object.freeze({
  platformName: 'VoteArena',
  tagline: 'Every Vote Counts. Every Contestant Matters.',
  supportEmail: '',
  supportPhone: '',
  defaultCurrency: 'NGN',
});

const DEFAULT_GLOBAL_SETTINGS = Object.freeze({
  bankAccountMode: BANK_ACCOUNT_MODE.PLATFORM,
  platformBankAccountId: null,
  security: { mfaRequiredRoles: ['SUPER_ADMIN', 'VERIFICATION_ADMIN'] },
});

module.exports = {
  COLLECTIONS,
  SETTINGS_DOCS,
  ADMIN_STATUS,
  COMPETITION_STATUS,
  RESULT_VISIBILITY,
  CONTESTANT_STATUS,
  SUBMISSION_STATUS,
  VOTE_ACTION,
  TRANSACTION_STATUS,
  BANK_ACCOUNT_MODE,
  NOTIFICATION_CHANNEL,
  DEFAULT_PUBLIC_SETTINGS,
  DEFAULT_GLOBAL_SETTINGS,
};
