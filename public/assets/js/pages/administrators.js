import { requireAdmin } from '../core/auth.js';
import { db } from '../core/firebase.js';
import { callFn } from '../core/api.js';
import { mountShell, bootError } from '../admin/shell.js';
import { PERMISSION_LABELS, ROLE_BADGE, ROLE_ICON } from '../admin/labels.js';
import {
  html, raw, $, $$, initials, relativeTime, formatDateTime, withBusy, showFieldError, clearFieldErrors,
} from '../ui/dom.js';
import { loadingState, emptyState, errorState } from '../ui/states.js';
import { toast } from '../ui/toast.js';
import { openModal, confirmDialog } from '../ui/modal.js';
import { renderIcons } from '../../vendor/icons.js';
import {
  collection, query, where, orderBy, limit, startAfter, getDocs,
} from '../../vendor/firebase.js';

const PAGE_SIZE = 20;
let session;
let competitions = []; // [{id, title}]
const state = { cursors: [], page: 0, lastDoc: null, rows: [] };

try {
  session = await requireAdmin();
  mountShell({ active: 'administrators', title: 'Administrators', session });
  if (!session.can('admins.manage')) {
    $('#va-page').innerHTML = emptyState('Not available', 'Only Super Administrators can manage administrator accounts.', 'lock');
    renderIcons($('#va-page'));
  } else {
    init();
  }
} catch (err) {
  bootError(err);
}

function init() {
  const roleSel = $('#adm-role');
  Object.entries(session.roleLabels).forEach(([k, label]) => roleSel.add(new Option(label, k)));
  let debounce;
  $('#adm-search').addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(resetAndLoad, 350); });
  $('#adm-filters').addEventListener('submit', (e) => { e.preventDefault(); resetAndLoad(); });
  roleSel.addEventListener('change', resetAndLoad);
  $('#adm-status').addEventListener('change', resetAndLoad);
  $('#adm-refresh').addEventListener('click', () => loadPage(state.page));
  $('#adm-next').addEventListener('click', () => loadPage(state.page + 1));
  $('#adm-prev').addEventListener('click', () => loadPage(state.page - 1));
  $('#adm-new').addEventListener('click', () => openAdminForm(null));
  $('#adm-rows').addEventListener('click', onRowAction);
  loadCompetitions();
  resetAndLoad();
}

async function loadCompetitions() {
  try {
    const snap = await getDocs(query(collection(db, 'competitions'), orderBy('title'), limit(300)));
    competitions = snap.docs.map((d) => ({ id: d.id, title: d.get('title') || d.id, status: d.get('status') }));
  } catch (err) {
    toast.error(`Couldn’t load competitions: ${err.message}`);
  }
}

function buildQuery() {
  const term = $('#adm-search').value.trim().toLowerCase();
  const role = $('#adm-role').value;
  const status = $('#adm-status').value;
  const cons = [];
  if (role) cons.push(where('role', '==', role));
  if (status) cons.push(where('status', '==', status));
  if (term) {
    cons.push(where('email', '>=', term), where('email', '<=', `${term}\uf8ff`), orderBy('email'));
  } else {
    cons.push(orderBy('createdAt', 'desc'));
  }
  return cons;
}

function resetAndLoad() {
  state.cursors = [null];
  loadPage(0);
}

async function loadPage(page) {
  const body = $('#adm-rows');
  const stateBox = $('#adm-state');
  body.innerHTML = '';
  stateBox.innerHTML = loadingState('Loading administrators…');
  renderIcons(stateBox);
  $('#adm-next').disabled = true;
  $('#adm-prev').disabled = true;
  try {
    const cons = buildQuery();
    const cursor = state.cursors[page];
    const q = query(collection(db, 'admins'), ...cons, ...(cursor ? [startAfter(cursor)] : []), limit(PAGE_SIZE + 1));
    const snap = await getDocs(q);
    const docs = snap.docs.slice(0, PAGE_SIZE);
    const hasMore = snap.docs.length > PAGE_SIZE;
    state.page = page;
    state.rows = docs.map((d) => ({ uid: d.id, ...d.data() }));
    if (hasMore) state.cursors[page + 1] = docs[docs.length - 1];
    $('#adm-next').disabled = !hasMore;
    $('#adm-prev').disabled = page === 0;
    $('#adm-count').textContent = state.rows.length
      ? `Showing ${page * PAGE_SIZE + 1}–${page * PAGE_SIZE + state.rows.length}`
      : '';
    stateBox.innerHTML = state.rows.length ? '' : emptyState('No administrators found', 'Adjust the filters or create a new administrator.', 'users');
    body.innerHTML = state.rows.map(rowHtml).join('');
  } catch (err) {
    stateBox.innerHTML = errorState(err.message, 'adm-retry');
    $('#adm-retry')?.addEventListener('click', () => loadPage(page));
  }
  renderIcons($('#va-page'));
}

function scopeText(a) {
  if (a.allCompetitions) return 'All competitions';
  const ids = a.competitionIds || [];
  if (!ids.length) return 'None assigned';
  const names = ids.map((id) => (competitions.find((c) => c.id === id) || {}).title || id);
  return names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ');
}

function rowHtml(a) {
  const isSelf = a.uid === session.admin.uid;
  const suspended = a.status === 'SUSPENDED';
  return html`<tr data-uid="${a.uid}">
    <td><div class="d-flex align-items-center gap-3"><div class="va-avatar">${initials(a.displayName)}</div>
      <div class="min-w-0"><div class="fw-bold">${a.displayName}${isSelf ? raw(' <span class="va-badge va-badge-muted ms-1">You</span>') : ''}</div>
      <div class="small text-muted">${a.email}</div></div></div></td>
    <td><span class="va-badge ${ROLE_BADGE[a.role] || 'va-badge-muted'}"><i data-lucide="${ROLE_ICON[a.role] || 'user'}"></i>${session.roleLabels[a.role] || a.role}</span>
      ${(a.extraPermissions || []).length ? raw(html`<div class="small text-muted mt-1">+${a.extraPermissions.length} grant${a.extraPermissions.length > 1 ? 's' : ''}</div>`) : ''}</td>
    <td class="small d-none d-lg-table-cell">${scopeText(a)}</td>
    <td><span class="va-badge va-badge-dot ${suspended ? 'va-badge-danger' : 'va-badge-emerald'}">${suspended ? 'Suspended' : 'Active'}</span></td>
    <td class="small d-none d-xl-table-cell">${a.mfaRequired ? 'Required' : 'Optional'}</td>
    <td class="small text-muted d-none d-md-table-cell" title="${formatDateTime(a.lastLoginAt)}">${relativeTime(a.lastLoginAt)}</td>
    <td class="text-end text-nowrap">${isSelf ? raw('<span class="small text-muted">—</span>') : raw(html`
      <button class="btn btn-soft btn-sm" data-action="edit" aria-label="Edit ${a.displayName}"><i data-lucide="pencil"></i><span class="d-none d-xxl-inline">Edit</span></button>
      ${suspended ? '' : raw(html`<button class="btn btn-soft btn-sm" data-action="link" aria-label="Password setup link for ${a.displayName}" title="Password setup link"><i data-lucide="link"></i></button>`)}
      ${suspended
        ? raw(html`<button class="btn btn-soft btn-sm" data-action="reactivate" aria-label="Reactivate ${a.displayName}"><i data-lucide="rotate-ccw"></i><span class="d-none d-xxl-inline">Reactivate</span></button>`)
        : raw(html`<button class="btn btn-soft-danger btn-sm" data-action="suspend" aria-label="Suspend ${a.displayName}"><i data-lucide="ban"></i><span class="d-none d-xxl-inline">Suspend</span></button>`)}`)}
    </td></tr>`;
}

async function onRowAction(e) {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const uid = btn.closest('tr').dataset.uid;
  const a = state.rows.find((r) => r.uid === uid);
  if (!a) return;
  const action = btn.dataset.action;
  if (action === 'edit') openAdminForm(a);
  if (action === 'link') {
    await withBusy(btn, async () => {
      try {
        const res = await callFn('adminGeneratePasswordLink', { uid });
        showSetupLink(a.email, res.setupLink, false);
      } catch (err) { toast.error(err); }
    }, '');
  }
  if (action === 'suspend' || action === 'reactivate') {
    const suspend = action === 'suspend';
    const { confirmed, reason } = await confirmDialog({
      title: suspend ? `Suspend ${a.displayName}?` : `Reactivate ${a.displayName}?`,
      message: suspend
        ? 'They will be signed out everywhere and lose all administrator access immediately.'
        : 'They will regain access with their current role and scope.',
      confirmText: suspend ? 'Suspend access' : 'Reactivate',
      danger: suspend,
      requireReason: true,
      reasonLabel: 'Reason (recorded in the audit log)',
    });
    if (!confirmed) return;
    try {
      await callFn('adminSetStatus', { uid, status: suspend ? 'SUSPENDED' : 'ACTIVE', reason });
      toast.success(suspend ? `${a.displayName} has been suspended.` : `${a.displayName} has been reactivated.`);
      loadPage(state.page);
    } catch (err) { toast.error(err); }
  }
}

function showSetupLink(email, link, isNew) {
  const { el } = openModal({
    title: isNew ? 'Administrator created' : 'Password setup link',
    body: html`
      ${isNew ? raw('<div class="alert alert-success d-flex gap-2"><i data-lucide="circle-check"></i><div>The account is ready.</div></div>') : ''}
      <p>Send this one-time link to <strong>${email}</strong> through a trusted channel so they can set their password. It expires after about an hour; generate a new one any time from the table.</p>
      <div class="input-group"><input class="form-control font-monospace small" id="setup-link" readonly value="${link}" aria-label="Setup link">
      <button class="btn btn-primary" id="copy-link" type="button"><i data-lucide="copy"></i>Copy</button></div>
      <p class="small text-muted mt-3 mb-0"><i data-lucide="shield-alert"></i> Anyone with this link can set the password. Never post it in a group chat.</p>`,
    footer: '<button class="btn btn-soft" data-bs-dismiss="modal">Done</button>',
  });
  el.querySelector('#copy-link').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success('Link copied to clipboard.');
    } catch {
      el.querySelector('#setup-link').select();
      toast.warning('Press Ctrl+C / ⌘C to copy the selected link.');
    }
  });
}

function permissionCheckboxes(role, selected) {
  if (role === 'SUPER_ADMIN') return '<p class="small text-muted mb-0">Super Administrators already hold every permission.</p>';
  const defaults = session.roleDefaults[role] || [];
  return session.grantablePermissions.map((p) => {
    const inRole = defaults.includes(p);
    return html`<div class="form-check">
      <input class="form-check-input" type="checkbox" name="extraPermissions" value="${p}" id="perm-${p}" ${inRole ? raw('checked disabled') : selected.includes(p) ? raw('checked') : ''}>
      <label class="form-check-label" for="perm-${p}">${PERMISSION_LABELS[p] || p}${inRole ? raw(' <span class="small text-muted">(included in role)</span>') : ''}</label></div>`;
  }).join('');
}

function competitionCheckboxes(selected) {
  if (!competitions.length) return '<p class="small text-muted mb-0">No competitions exist yet. You can assign competitions later.</p>';
  return competitions.map((c) => html`<div class="form-check">
    <input class="form-check-input" type="checkbox" name="competitionIds" value="${c.id}" id="comp-${c.id}" ${selected.includes(c.id) ? raw('checked') : ''}>
    <label class="form-check-label" for="comp-${c.id}">${c.title} <span class="small text-muted">${c.status || ''}</span></label></div>`).join('');
}

function openAdminForm(existing) {
  const isEdit = Boolean(existing);
  const role0 = existing ? existing.role : 'VERIFICATION_ADMIN';
  const body = html`
    <form id="admin-form" novalidate>
      <div class="row g-3">
        <div class="col-md-6">
          <label class="form-label" for="f-name">Full name</label>
          <input class="form-control" id="f-name" name="displayName" required minlength="2" maxlength="80" value="${existing ? existing.displayName : ''}">
          <div class="invalid-feedback">Enter a name (2–80 characters).</div>
        </div>
        <div class="col-md-6">
          <label class="form-label" for="f-email">Email address</label>
          <input class="form-control" id="f-email" name="email" type="email" required maxlength="254" value="${existing ? existing.email : ''}" ${isEdit ? raw('disabled') : ''}>
          <div class="invalid-feedback">Enter a valid email address.</div>
          ${isEdit ? raw('<div class="form-text">Email cannot be changed.</div>') : ''}
        </div>
        <div class="col-12">
          <label class="form-label" for="f-role">Role</label>
          <select class="form-select" id="f-role" name="role" required>
            ${Object.entries(session.roleLabels).map(([k, label]) => raw(html`<option value="${k}" ${k === role0 ? raw('selected') : ''}>${label}</option>`))}
          </select>
        </div>
        <div class="col-md-6" id="f-comps-wrap">
          <fieldset><legend class="form-label">Assigned competitions</legend>
          <div class="border rounded p-2" style="max-height:13rem;overflow:auto" id="f-comps">${raw(competitionCheckboxes(existing ? existing.competitionIds || [] : []))}</div>
          <div class="form-text">Scoped roles can only see and act on these competitions (max 30).</div></fieldset>
        </div>
        <div class="col-md-6">
          <fieldset><legend class="form-label">Additional permissions</legend>
          <div id="f-perms">${raw(permissionCheckboxes(role0, existing ? existing.extraPermissions || [] : []))}</div></fieldset>
        </div>
      </div>
    </form>`;
  const footer = `<button class="btn btn-soft" data-bs-dismiss="modal">Cancel</button>
    <button class="btn btn-primary" id="f-submit" form="admin-form" type="submit"><i data-lucide="${isEdit ? 'save' : 'plus'}"></i>${isEdit ? 'Save changes' : 'Create administrator'}</button>`;
  const { el, close } = openModal({ title: isEdit ? `Edit ${existing.displayName}` : 'New administrator', body, footer, size: 'modal-lg' });
  const form = el.querySelector('#admin-form');
  const roleSel = form.querySelector('#f-role');
  const syncRole = () => {
    const role = roleSel.value;
    el.querySelector('#f-comps-wrap').hidden = role === 'SUPER_ADMIN';
    const selected = $$('input[name="extraPermissions"]:checked:not(:disabled)', form).map((i) => i.value);
    el.querySelector('#f-perms').innerHTML = permissionCheckboxes(role, selected);
  };
  roleSel.addEventListener('change', syncRole);
  el.querySelector('#f-comps-wrap').hidden = role0 === 'SUPER_ADMIN';

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearFieldErrors(form);
    form.classList.add('was-validated');
    if (!form.checkValidity()) return;
    const role = roleSel.value;
    const competitionIds = role === 'SUPER_ADMIN' ? [] : $$('input[name="competitionIds"]:checked', form).map((i) => i.value);
    if (competitionIds.length > 30) { toast.error('Assign at most 30 competitions.'); return; }
    const payload = {
      displayName: form.displayName.value.trim(),
      role,
      competitionIds,
      extraPermissions: role === 'SUPER_ADMIN' ? [] : $$('input[name="extraPermissions"]:checked:not(:disabled)', form).map((i) => i.value),
    };
    if (role === 'SUPER_ADMIN' && (!existing || existing.role !== 'SUPER_ADMIN')) {
      const { confirmed } = await confirmDialog({
        title: 'Grant full platform control?',
        message: 'Super Administrators can manage every competition, bank account, payment, administrator and setting.',
        confirmText: 'Yes, grant Super Administrator',
        danger: true,
      });
      if (!confirmed) return;
    }
    await withBusy(el.querySelector('#f-submit'), async () => {
      try {
        if (isEdit) {
          await callFn('adminUpdate', { uid: existing.uid, ...payload });
          toast.success('Administrator updated.');
          close();
        } else {
          const res = await callFn('adminCreate', { ...payload, email: form.email.value.trim() });
          close();
          showSetupLink(res.admin.email, res.setupLink, true);
          if (res.promotedExistingUser) toast.warning('An existing account with this email was promoted to administrator.');
        }
        resetAndLoad();
      } catch (err) {
        if (err.code === 'invalid-argument' && err.details && err.details.field && showFieldError(form, err.details.field, err.message)) return;
        toast.error(err);
      }
    }, isEdit ? 'Saving…' : 'Creating…');
  });
}
