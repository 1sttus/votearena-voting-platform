/**
 * Admin layout: renders the sidebar (only links the admin is permitted to use) and the top bar
 * around the page's <main id="va-page">, then reveals the app.
 * Navigation grows phase by phase; every link here leads to a working page.
 */
import { html, initials } from '../ui/dom.js';
import { logout } from '../core/auth.js';
import { usingEmulators } from '../core/firebase.js';
import { renderIcons } from '../../vendor/icons.js';

const NAV = [
  { section: 'Overview' },
  { id: 'overview', href: '/admin/', icon: 'layout-dashboard', label: 'Dashboard Overview' },
  { section: 'Competitions' },
  { id: 'competitions', href: '/admin/competitions', icon: 'trophy', label: 'Competitions', permission: 'competitions.read' },
  { id: 'contestants', href: '/admin/contestants', icon: 'users', label: 'Contestants', permission: 'contestants.read' },
  { id: 'payments', href: '/admin/payments', icon: 'badge-check', label: 'Payment Verification', permission: 'payments.verify' },
  { id: 'submissions', href: '/admin/submissions', icon: 'receipt', label: 'Voting Submissions', permission: 'submissions.read' },
  { section: 'Platform' },
  { id: 'bank-accounts', href: '/admin/bank-accounts', icon: 'landmark', label: 'Bank Accounts', permission: 'bank_accounts.read' },
  { id: 'administrators', href: '/admin/administrators', icon: 'user-check', label: 'Administrators', permission: 'admins.manage' },
  { id: 'settings', href: '/admin/settings', icon: 'settings', label: 'Platform Settings', permission: 'settings.manage' },
  { section: 'Account' },
  { id: 'security', href: '/admin/security', icon: 'shield-check', label: 'Account Security' },
];

export function mountShell({ active, title, session }) {
  const app = document.getElementById('va-app');
  const { admin } = session;
  const items = NAV.filter((n) => n.section || !n.permission || session.can(n.permission));
  // Drop section headings that ended up with no links.
  const visible = items.filter((n, i) => !n.section || (items[i + 1] && !items[i + 1].section));

  const sidebar = document.createElement('aside');
  sidebar.className = 'va-sidebar';
  sidebar.id = 'va-sidebar';
  sidebar.setAttribute('aria-label', 'Admin navigation');
  sidebar.innerHTML = html`
    <div class="va-sidebar-head">
      <a href="/admin/" class="va-brand text-white"><span class="va-brand-mark"><i data-lucide="vote"></i></span><span>Vote<span class="accent">Arena</span></span></a>
      <button type="button" class="btn btn-icon text-white d-lg-none" id="va-nav-close" aria-label="Close menu"><i data-lucide="x"></i></button>
    </div>
    <nav>${visible.map((n) => (n.section
      ? { __raw: true, value: html`<div class="va-nav-label">${n.section}</div>` }
      : { __raw: true, value: html`<a class="va-nav-link ${n.id === active ? 'active' : ''}" href="${n.href}" ${n.id === active ? { __raw: true, value: 'aria-current="page"' } : ''}><i data-lucide="${n.icon}"></i>${n.label}</a>` }))}
      <div class="va-nav-label">Session</div>
      <button type="button" class="va-nav-link" id="va-logout"><i data-lucide="log-out"></i>Logout</button>
    </nav>
    <div class="va-sidebar-foot">
      <div class="va-sidebar-user">
        <div class="va-avatar">${initials(admin.displayName)}</div>
        <div class="min-w-0"><div class="name text-truncate">${admin.displayName}</div><div class="role">${admin.roleLabel}</div></div>
      </div>
      ${usingEmulators ? { __raw: true, value: '<div class="va-badge va-badge-gold mt-2"><i data-lucide="info"></i>Emulator mode</div>' } : ''}
    </div>`;

  const backdrop = document.createElement('div');
  backdrop.className = 'va-backdrop';
  backdrop.id = 'va-backdrop';

  const main = document.createElement('div');
  main.className = 'va-main';
  const topbar = document.createElement('header');
  topbar.className = 'va-topbar';
  topbar.innerHTML = html`
    <button type="button" class="btn btn-soft btn-icon d-lg-none" id="va-nav-open" aria-label="Open menu" aria-controls="va-sidebar"><i data-lucide="menu"></i></button>
    <h1>${title}</h1>
    <div class="ms-auto d-flex align-items-center gap-2">
      ${session.mfaSatisfied && admin.mfaRequired ? { __raw: true, value: '<span class="va-badge va-badge-emerald d-none d-sm-inline-flex"><i data-lucide="badge-check"></i>MFA verified</span>' } : ''}
      <span class="va-badge va-badge-navy d-none d-md-inline-flex">${admin.email}</span>
    </div>`;
  const page = document.getElementById('va-page');
  main.appendChild(topbar);
  main.appendChild(page);
  app.prepend(main);
  app.prepend(backdrop);
  app.prepend(sidebar);

  const open = () => { sidebar.classList.add('open'); backdrop.classList.add('show'); };
  const close = () => { sidebar.classList.remove('open'); backdrop.classList.remove('show'); };
  topbar.querySelector('#va-nav-open').addEventListener('click', open);
  sidebar.querySelector('#va-nav-close').addEventListener('click', close);
  backdrop.addEventListener('click', close);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  sidebar.querySelector('#va-logout').addEventListener('click', () => logout());

  document.title = `${title} · VoteArena Admin`;
  document.getElementById('va-boot')?.remove();
  app.hidden = false;
  renderIcons(app);
}

/** Show a fatal boot error (e.g. backend unreachable) instead of a blank page. */
export function bootError(err) {
  const boot = document.getElementById('va-boot');
  if (!boot) return;
  boot.innerHTML = `<div class="va-card" style="max-width:28rem"><div class="va-state error" role="alert">
    <div class="va-state-icon"><i data-lucide="triangle-alert"></i></div><h3>Unable to load the dashboard</h3>
    <p></p><button class="btn btn-primary" type="button" data-reload><i data-lucide="refresh-cw"></i>Retry</button></div></div>`;
  boot.querySelector('p').textContent = (err && err.message) || 'Unexpected error.';
  boot.querySelector('[data-reload]').addEventListener('click', () => window.location.reload());
  renderIcons(boot);
}
