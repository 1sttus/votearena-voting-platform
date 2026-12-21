/** Human-readable labels for permissions (display only — the backend matrix is authoritative). */
export const PERMISSION_LABELS = {
  'competitions.read': 'View competitions',
  'competitions.create': 'Create competitions',
  'competitions.update': 'Edit competitions',
  'competitions.publish': 'Publish & schedule competitions',
  'competitions.close': 'Close voting & complete competitions',
  'competitions.archive': 'Archive competitions',
  'contestants.read': 'View contestants',
  'contestants.manage': 'Manage contestants',
  'submissions.read': 'View voting submissions',
  'payments.verify': 'Approve, reject & flag payments',
  'votes.adjust': 'Audited vote adjustments',
  'reports.competition': 'Competition analytics',
  'reports.financial': 'Financial reports',
  'results.publish': 'Publish final results',
  'bank_accounts.read': 'View bank accounts',
  'bank_accounts.manage': 'Manage bank accounts',
  'admins.manage': 'Manage administrators',
  'settings.manage': 'Manage platform settings',
  'audit.read': 'View audit logs',
};

export const ROLE_BADGE = {
  SUPER_ADMIN: 'va-badge-gold',
  VERIFICATION_ADMIN: 'va-badge-emerald',
  COMPETITION_MANAGER: 'va-badge-navy',
};

export const ROLE_ICON = { SUPER_ADMIN: 'crown', VERIFICATION_ADMIN: 'badge-check', COMPETITION_MANAGER: 'trophy' };
