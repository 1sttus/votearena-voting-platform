import { requireAdmin } from '../core/auth.js';
import { db } from '../core/firebase.js';
import { mountShell, bootError } from '../admin/shell.js';
import { PERMISSION_LABELS, ROLE_ICON } from '../admin/labels.js';
import { html, $, relativeTime, formatDateTime } from '../ui/dom.js';
import { loadingState, emptyState, errorState } from '../ui/states.js';
import { renderIcons } from '../../vendor/icons.js';
import {
  collection, query, where, orderBy, limit, getDocs, getDoc, doc, getCountFromServer,
} from '../../vendor/firebase.js';

let session;
try {
  session = await requireAdmin();
  mountShell({ active: 'overview', title: 'Dashboard Overview', session });
  await render();
} catch (err) {
  bootError(err);
}

async function render() {
  const { admin } = session;
  $('#ov-name').textContent = admin.displayName;
  $('#ov-role').innerHTML = html`<i data-lucide="${ROLE_ICON[admin.role] || 'user'}"></i>${admin.roleLabel}`;
  $('#ov-last-login').textContent = admin.lastLoginAt ? formatDateTime(admin.lastLoginAt) : 'First sign-in';
  $('#ov-mfa-text').textContent = admin.mfaRequired
    ? (session.mfaSatisfied ? 'Required for your role — verified this session.' : 'Required for your role.')
    : 'Optional for your role. Recommended.';

  const extras = admin.extraPermissions || [];
  $('#ov-extra-note').textContent = extras.length ? ` plus ${extras.length} additional grant${extras.length > 1 ? 's' : ''}` : '';
  $('#ov-perms').innerHTML = admin.permissions.map((p) => html`<span class="va-chip" title="${p}">${PERMISSION_LABELS[p] || p}${extras.includes(p) ? ' ★' : ''}</span>`).join('');

  await renderScope();
  renderIcons($('#va-page'));

  const tasks = [];
  if (session.can('admins.manage')) tasks.push(renderStats());
  if (session.can('audit.read')) tasks.push(renderAudit());
  await Promise.all(tasks);
}

async function renderScope() {
  const { admin } = session;
  const el = $('#ov-scope');
  if (admin.allCompetitions) { el.textContent = 'You have access to every competition on the platform.'; return; }
  const ids = admin.competitionIds || [];
  if (!ids.length) { el.textContent = 'No competitions are assigned to you yet. Ask a Super Administrator to assign one.'; return; }
  const snaps = await Promise.all(ids.map((id) => getDoc(doc(db, 'competitions', id)).catch(() => null)));
  const titles = snaps.filter((s) => s && s.exists()).map((s) => s.get('title'));
  el.textContent = `Assigned to ${ids.length} competition${ids.length > 1 ? 's' : ''}: ${titles.join(', ') || ids.join(', ')}`;
}

async function renderStats() {
  const wrap = $('#ov-stats');
  wrap.hidden = false;
  const cards = [
    { label: 'Administrators', icon: 'users', tone: '', q: collection(db, 'admins') },
    { label: 'Active', icon: 'circle-check', tone: '', q: query(collection(db, 'admins'), where('status', '==', 'ACTIVE')) },
    { label: 'Suspended', icon: 'ban', tone: 'gold', q: query(collection(db, 'admins'), where('status', '==', 'SUSPENDED')) },
    { label: 'Super administrators', icon: 'crown', tone: 'navy', q: query(collection(db, 'admins'), where('role', '==', 'SUPER_ADMIN'), where('status', '==', 'ACTIVE')) },
  ];
  wrap.innerHTML = cards.map((c, i) => html`
    <div class="col-6 col-xl-3"><div class="va-card va-stat h-100"><div class="va-card-body">
      <div class="d-flex justify-content-between align-items-start mb-2"><span class="va-stat-label">${c.label}</span>
      <span class="va-stat-icon ${c.tone}"><i data-lucide="${c.icon}"></i></span></div>
      <div class="va-stat-value" id="stat-${i}"><span class="va-skeleton d-inline-block" style="width:3rem;height:1.8rem"></span></div>
    </div></div></div>`).join('');
  renderIcons(wrap);
  await Promise.all(cards.map(async (c, i) => {
    try {
      const snap = await getCountFromServer(c.q);
      $(`#stat-${i}`).textContent = snap.data().count.toLocaleString('en-NG');
    } catch {
      $(`#stat-${i}`).textContent = '—';
    }
  }));
}

async function renderAudit() {
  const section = $('#ov-audit-section');
  const box = $('#ov-audit');
  section.hidden = false;
  const load = async () => {
    box.innerHTML = loadingState('Loading activity…');
    renderIcons(box);
    try {
      const snap = await getDocs(query(collection(db, 'audit_logs'), orderBy('createdAt', 'desc'), limit(8)));
      if (snap.empty) { box.innerHTML = emptyState('No activity yet', 'Administrative actions will appear here.', 'scroll-text'); }
      else {
        box.innerHTML = `<ul class="list-group list-group-flush">${snap.docs.map((d) => {
          const a = d.data();
          return html`<li class="list-group-item px-4 py-3 d-flex gap-3 align-items-start">
            <span class="va-stat-icon navy" style="width:2rem;height:2rem;border-radius:.6rem;display:grid;place-items:center;background:#e5e9f5;color:#1b2d5c"><i data-lucide="${a.action.startsWith('auth.') ? 'log-in' : a.action.startsWith('settings.') ? 'settings' : 'users'}"></i></span>
            <div class="flex-grow-1 min-w-0"><div class="fw-semibold text-truncate">${a.summary || a.action}</div>
            <div class="small text-muted">${a.actorEmail || a.actorUid} · <span class="va-chip">${a.action}</span></div></div>
            <span class="small text-muted text-nowrap" title="${formatDateTime(a.createdAt)}">${relativeTime(a.createdAt)}</span></li>`;
        }).join('')}</ul>`;
      }
    } catch (err) {
      box.innerHTML = errorState(err.message, 'ov-audit-retry');
      $('#ov-audit-retry')?.addEventListener('click', load);
    }
    renderIcons(box);
  };
  $('#ov-audit-refresh').addEventListener('click', load);
  await load();
}
