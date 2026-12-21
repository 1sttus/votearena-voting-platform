import { requireAdmin } from '../core/auth.js';
import { db } from '../core/firebase.js';
import { mountShell, bootError } from '../admin/shell.js';
import { PERMISSION_LABELS, ROLE_ICON } from '../admin/labels.js';
import { html, raw, $, relativeTime, formatDateTime } from '../ui/dom.js';
import { naira, number, competitionPhase, submissionBadge } from '../ui/format.js';
import { loadScopedCompetitions, scopeConstraint } from '../admin/scope.js';
import { loadingState, emptyState, errorState } from '../ui/states.js';
import { renderIcons } from '../../vendor/icons.js';
import {
  collection, query, where, orderBy, limit, getDocs, getDoc, doc, getCountFromServer, getAggregateFromServer, sum, Timestamp,
} from '../../vendor/firebase.js';

const EMERALD = '#059669';
const GRID = '#ece7da';
const INK2 = '#5b6478';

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
  if (session.can('competitions.read')) tasks.push(renderKpis(), renderCharts());
  if (session.can('submissions.read')) tasks.push(renderPayments());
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

// ---------------------------------------------------------------------------
// Competition KPIs, charts and payment activity (scoped to the admin's competitions)
// ---------------------------------------------------------------------------

function kpiCard(i, c) {
  return html`<div class="col-6 col-md-4 col-xl-3"><div class="va-card va-stat h-100"><div class="va-card-body">
    <div class="d-flex justify-content-between align-items-start mb-2"><span class="va-stat-label">${c.label}</span>
    <span class="va-stat-icon ${c.tone || ''}"><i data-lucide="${c.icon}"></i></span></div>
    <div class="va-stat-value" id="kpi-${i}"><span class="va-skeleton d-inline-block" style="width:3rem;height:1.8rem"></span></div>
    ${c.hint ? raw(html`<div class="small text-muted mt-1">${c.hint}</div>`) : ''}
  </div></div></div>`;
}

async function safe(fn) { try { return await fn(); } catch (e) { console.warn(e); return null; } }

async function renderKpis() {
  const wrap = $('#ov-kpis');
  wrap.hidden = false;
  const cards = [
    { label: 'Competitions', icon: 'trophy' },
    { label: 'Voting open', icon: 'play' },
    { label: 'Upcoming', icon: 'calendar-clock', tone: 'navy' },
    { label: 'Contestants', icon: 'users' },
    { label: 'Approved votes', icon: 'badge-check', tone: 'gold' },
  ];
  const canSubs = session.can('submissions.read');
  const canMoney = session.can('payments.verify') || session.can('reports.financial');
  if (canSubs) cards.push({ label: 'Pending verification', icon: 'hourglass', tone: 'gold' });
  if (canMoney) cards.push({ label: 'Confirmed revenue', icon: 'banknote', tone: 'navy' });
  wrap.innerHTML = cards.map((c, i) => kpiCard(i, c)).join('');
  renderIcons(wrap);
  const set = (i, v) => { const el = $(`#kpi-${i}`); if (el) el.textContent = v ?? '—'; };

  const comps = await safe(() => loadScopedCompetitions(session));
  if (comps) {
    const phases = comps.map((c) => competitionPhase(c));
    set(0, number(comps.length));
    set(1, number(phases.filter((p) => p === 'OPEN').length));
    set(2, number(phases.filter((p) => p === 'UPCOMING').length));
    set(3, number(comps.reduce((a, c) => a + (c.contestantCount || 0), 0)));
  } else [0, 1, 2, 3].forEach((i) => set(i, '—'));

  const scope = scopeConstraint(session);
  const votes = await safe(() => getAggregateFromServer(query(collection(db, 'contestants'), ...scope), { v: sum('approvedVoteTotal') }));
  set(4, votes ? number(votes.data().v) : '—');
  let i = 5;
  if (canSubs) {
    const idx = i++;
    const pending = await safe(() => getCountFromServer(query(collection(db, 'voting_submissions'), ...scope, where('status', '==', 'PENDING'))));
    set(idx, pending ? number(pending.data().count) : '—');
  }
  if (canMoney) {
    const idx = i++;
    const rev = await safe(() => getAggregateFromServer(query(collection(db, 'transactions'), ...scope, where('status', '==', 'CONFIRMED')), { a: sum('amountMinor') }));
    set(idx, rev ? naira(rev.data().a) : '—');
  }
}

function dataTable(headers, rows) {
  if (!rows.length) return '<p class="text-muted mb-0 mt-2">No data yet.</p>';
  return html`<table class="table table-sm mt-2 mb-0"><thead><tr>${headers.map((h) => raw(html`<th scope="col">${h}</th>`))}</tr></thead>
    <tbody>${rows.map((r) => raw(html`<tr>${r.map((c) => raw(html`<td>${c}</td>`))}</tr>`))}</tbody></table>`;
}

function baseOptions(horizontal = false) {
  return {
  responsive: true, maintainAspectRatio: false, animation: { duration: 400 },
  indexAxis: horizontal ? 'y' : 'x',
  interaction: { mode: 'index', intersect: false },
  plugins: { legend: { display: false }, tooltip: { backgroundColor: '#0b1630', padding: 10, cornerRadius: 8, displayColors: false } },
  scales: {
    x: { grid: { display: horizontal, color: GRID, drawTicks: false }, border: { display: false }, ticks: { color: INK2, font: { family: 'Manrope', size: 11 }, precision: 0 } },
    y: { grid: { display: !horizontal, color: GRID, drawTicks: false }, border: { display: false }, ticks: { color: INK2, font: { family: 'Manrope', size: 11 }, precision: 0 }, beginAtZero: true },
  },
  };
}

async function renderCharts() {
  $('#ov-charts').hidden = false;
  const { Chart } = await import('../../vendor/chart.js');
  const scope = scopeConstraint(session);

  // Daily submissions (needs submissions.read).
  const dailyBox = $('#ch-daily').parentElement;
  if (session.can('submissions.read')) {
    const days = 14;
    const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - (days - 1));
    const snap = await safe(() => getDocs(query(collection(db, 'voting_submissions'), ...scope,
      where('createdAt', '>=', Timestamp.fromDate(start)), orderBy('createdAt'), limit(2000))));
    const buckets = Array.from({ length: days }, (_, k) => { const d = new Date(start); d.setDate(d.getDate() + k); return { d, n: 0 }; });
    snap?.docs.forEach((d) => {
      const t = d.get('createdAt')?.toDate?.();
      if (!t) return;
      const k = Math.floor((t - start) / 86400000);
      if (buckets[k]) buckets[k].n += 1;
    });
    const labels = buckets.map((b) => b.d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short' }));
    new Chart($('#ch-daily'), {
      type: 'line',
      data: { labels, datasets: [{ label: 'Submissions', data: buckets.map((b) => b.n), borderColor: EMERALD, backgroundColor: 'rgba(5,150,105,.10)', fill: true, borderWidth: 2, cubicInterpolationMode: 'monotone', pointRadius: 0, pointHoverRadius: 5, pointHoverBorderColor: '#fff', pointHoverBorderWidth: 2, pointBackgroundColor: EMERALD }] },
      options: baseOptions(),
    });
    $('#ch-daily-table').innerHTML = dataTable(['Day', 'Submissions'], buckets.map((b, k) => [labels[k], b.n]));
  } else {
    dailyBox.innerHTML = emptyState('Not in your role', 'Submission trends need the “View submissions” permission.', 'lock');
  }

  // Top contestants by approved votes.
  const top = await safe(() => getDocs(query(collection(db, 'contestants'), ...scope, orderBy('approvedVoteTotal', 'desc'), limit(8))));
  const rows = (top?.docs || []).map((d) => d.data()).filter((c) => (c.approvedVoteTotal || 0) > 0);
  if (!rows.length) {
    $('#ch-top').parentElement.innerHTML = emptyState('No approved votes yet', 'Contestants appear here once payments are approved.', 'medal');
  } else {
    new Chart($('#ch-top'), {
      type: 'bar',
      data: { labels: rows.map((c) => `#${c.contestantNumber} ${c.fullName}`), datasets: [{ label: 'Approved votes', data: rows.map((c) => c.approvedVoteTotal), backgroundColor: EMERALD, borderRadius: 4, borderSkipped: 'start', maxBarThickness: 22 }] },
      options: baseOptions(true),
    });
  }
  $('#ch-top-table').innerHTML = dataTable(['Contestant', 'Approved votes'], rows.map((c) => [`#${c.contestantNumber} ${c.fullName}`, number(c.approvedVoteTotal)]));
  renderIcons($('#ov-charts'));
}

async function renderPayments() {
  const section = $('#ov-payments-section');
  const box = $('#ov-payments');
  section.hidden = false;
  box.innerHTML = loadingState('Loading payment activity…');
  renderIcons(box);
  try {
    const snap = await getDocs(query(collection(db, 'voting_submissions'), ...scopeConstraint(session), orderBy('createdAt', 'desc'), limit(8)));
    if (snap.empty) box.innerHTML = emptyState('No submissions yet', 'Vote submissions from the public will appear here.', 'receipt');
    else {
      box.innerHTML = `<div class="table-responsive"><table class="table va-table mb-0"><thead><tr><th scope="col">Reference</th><th scope="col">Contestant</th><th scope="col" class="d-none d-md-table-cell">Competition</th><th scope="col" class="text-end">Amount</th><th scope="col">Status</th><th scope="col" class="d-none d-lg-table-cell">Created</th></tr></thead><tbody>${snap.docs.map((d) => {
        const s = d.data();
        return html`<tr><td class="va-mono small">${s.paymentReference}</td><td>${s.contestantName} <span class="text-muted small">#${s.contestantNumber}</span></td>
          <td class="small d-none d-md-table-cell">${s.competitionTitle}</td><td class="text-end fw-bold">${naira(s.amountMinor)}</td><td>${raw(submissionBadge(s.status))}</td>
          <td class="small text-muted d-none d-lg-table-cell" title="${formatDateTime(s.createdAt)}">${relativeTime(s.createdAt)}</td></tr>`;
      }).join('')}</tbody></table></div>`;
    }
  } catch (err) {
    box.innerHTML = errorState(err.message);
  }
  renderIcons(box);
}
