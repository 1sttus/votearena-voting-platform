import { requireAdmin } from '../core/auth.js';
import { db } from '../core/firebase.js';
import { callFn } from '../core/api.js';
import { mountShell, bootError } from '../admin/shell.js';
import { html, raw, $, relativeTime, formatDateTime, withBusy, showFieldError, clearFieldErrors } from '../ui/dom.js';
import { loadingState, emptyState, errorState } from '../ui/states.js';
import { toast } from '../ui/toast.js';
import { openModal, confirmDialog } from '../ui/modal.js';
import { renderIcons } from '../../vendor/icons.js';
import { collection, getDocs, getDoc, doc, query, orderBy, limit } from '../../vendor/firebase.js';

let session;
let rows = [];
let competitions = [];
let platformAccountId = null;

try {
  session = await requireAdmin();
  mountShell({ active: 'bank-accounts', title: 'Bank Accounts', session });
  if (!session.can('bank_accounts.read')) {
    $('#va-page').innerHTML = emptyState('Not available', 'Only Super Administrators can view bank accounts.', 'lock');
    renderIcons($('#va-page'));
  } else init();
} catch (err) {
  bootError(err);
}

function init() {
  const canManage = session.can('bank_accounts.manage');
  $('#ba-new').hidden = !canManage;
  $('#ba-new').addEventListener('click', () => openForm(null));
  $('#ba-rows').addEventListener('click', onAction);
  getDocs(query(collection(db, 'competitions'), orderBy('createdAt', 'desc'), limit(300)))
    .then((s) => { competitions = s.docs.map((d) => ({ id: d.id, title: d.get('title') })); }).catch(() => {});
  load();
}

async function load() {
  const box = $('#ba-state');
  $('#ba-rows').innerHTML = '';
  box.innerHTML = loadingState('Loading bank accounts…');
  renderIcons(box);
  try {
    const [snap, g] = await Promise.all([
      getDocs(query(collection(db, 'bank_accounts'), orderBy('createdAt', 'desc'), limit(200))),
      session.can('settings.manage') ? getDoc(doc(db, 'platform_settings', 'global')) : Promise.resolve(null),
    ]);
    platformAccountId = g && g.exists() ? g.get('platformBankAccountId') : null;
    rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    $('#ba-rows').innerHTML = rows.map(rowHtml).join('');
    box.innerHTML = rows.length ? '' : emptyState('No bank accounts yet', 'Add the account voters should pay into, then select it in Platform Settings.', 'landmark');
  } catch (err) {
    box.innerHTML = errorState(err.message, 'ba-retry');
    $('#ba-retry')?.addEventListener('click', load);
  }
  renderIcons($('#va-page'));
}

function rowHtml(b) {
  const can = session.can('bank_accounts.manage');
  const active = b.status === 'ACTIVE';
  const comp = b.competitionId ? (competitions.find((c) => c.id === b.competitionId) || {}).title || b.competitionId : '';
  return html`<tr data-id="${b.id}">
    <td><div class="d-flex align-items-center gap-3"><span class="va-thumb"><i data-lucide="landmark"></i></span><div class="min-w-0">
      <div class="va-row-title">${b.bankName} · <span class="va-mono">${b.accountNumber}</span>${b.id === platformAccountId ? raw(' <span class="va-badge va-badge-gold ms-1">Platform default</span>') : ''}</div>
      <div class="small text-muted">${b.accountName}${b.label ? ` — ${b.label}` : ''}</div></div></div></td>
    <td class="small d-none d-md-table-cell">${b.scope === 'COMPETITION' ? `Competition: ${comp}` : 'Platform'}</td>
    <td><span class="va-badge va-badge-dot ${active ? 'va-badge-emerald' : 'va-badge-muted'}">${active ? 'Active' : 'Inactive'}</span></td>
    <td class="small text-muted d-none d-lg-table-cell" title="${formatDateTime(b.updatedAt)}">${relativeTime(b.updatedAt)}</td>
    <td class="text-end text-nowrap">${can ? raw(html`
      <button class="btn btn-soft btn-sm" data-action="edit" aria-label="Edit ${b.bankName} ${b.accountNumber}"><i data-lucide="pencil"></i><span class="d-none d-xl-inline">Edit</span></button>
      ${active
        ? raw(html`<button class="btn btn-soft-danger btn-sm" data-action="INACTIVE" aria-label="Deactivate ${b.accountNumber}"><i data-lucide="ban"></i><span class="d-none d-xl-inline">Deactivate</span></button>`)
        : raw(html`<button class="btn btn-soft btn-sm" data-action="ACTIVE" aria-label="Activate ${b.accountNumber}"><i data-lucide="rotate-ccw"></i><span class="d-none d-xl-inline">Activate</span></button>`)}`) : ''}
    </td></tr>`;
}

async function onAction(e) {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const b = rows.find((r) => r.id === btn.closest('tr').dataset.id);
  if (!b) return;
  if (btn.dataset.action === 'edit') return openForm(b);
  const deactivate = btn.dataset.action === 'INACTIVE';
  const { confirmed } = await confirmDialog({
    title: `${deactivate ? 'Deactivate' : 'Activate'} ${b.bankName} ${b.accountNumber}?`,
    message: deactivate ? 'New vote submissions will no longer be given this account. Existing submissions keep the details they were shown.' : 'The account can be used for new vote submissions again.',
    confirmText: deactivate ? 'Deactivate' : 'Activate', danger: deactivate,
  });
  if (!confirmed) return;
  try {
    await callFn('bankAccountSetStatus', { bankAccountId: b.id, status: btn.dataset.action });
    toast.success(deactivate ? 'Account deactivated.' : 'Account activated.');
    load();
  } catch (err) { toast.error(err); }
}

function openForm(existing) {
  const isEdit = Boolean(existing);
  const b = existing || { scope: 'PLATFORM' };
  const body = html`
    <form id="ba-form" novalidate>
      <div class="alert alert-warning small d-flex gap-2"><i data-lucide="shield-alert"></i><div>Enter only the details voters need to make a transfer. Never enter online-banking usernames, passwords, PINs or tokens.</div></div>
      <div class="row g-3">
        <div class="col-md-6"><label class="form-label" for="b-bank">Bank name</label>
          <input class="form-control" id="b-bank" name="bankName" required minlength="2" maxlength="80" value="${b.bankName || ''}"></div>
        <div class="col-md-6"><label class="form-label" for="b-num">Account number (NUBAN)</label>
          <input class="form-control va-mono" id="b-num" name="accountNumber" required pattern="[0-9]{10}" inputmode="numeric" maxlength="10" value="${b.accountNumber || ''}">
          <div class="invalid-feedback">Enter the 10-digit account number.</div></div>
        <div class="col-md-6"><label class="form-label" for="b-name">Account name</label>
          <input class="form-control" id="b-name" name="accountName" required minlength="2" maxlength="120" value="${b.accountName || ''}"></div>
        <div class="col-md-6"><label class="form-label" for="b-label">Internal label <span class="text-muted fw-normal">(optional)</span></label>
          <input class="form-control" id="b-label" name="label" maxlength="60" value="${b.label || ''}"></div>
        <div class="col-md-6"><label class="form-label" for="b-scope">Used for</label>
          <select class="form-select" id="b-scope" name="scope" ${isEdit ? raw('disabled') : ''}>
            <option value="PLATFORM" ${b.scope === 'PLATFORM' ? raw('selected') : ''}>Whole platform</option>
            <option value="COMPETITION" ${b.scope === 'COMPETITION' ? raw('selected') : ''}>One competition</option></select>
          ${isEdit ? raw('<div class="form-text">Scope cannot be changed after creation.</div>') : ''}</div>
        <div class="col-md-6" id="b-comp-wrap" ${b.scope === 'COMPETITION' ? '' : raw('hidden')}><label class="form-label" for="b-comp">Competition</label>
          <select class="form-select" id="b-comp" name="competitionId" ${isEdit ? raw('disabled') : ''}>${competitions.map((c) => raw(html`<option value="${c.id}" ${c.id === b.competitionId ? raw('selected') : ''}>${c.title}</option>`))}</select></div>
      </div>
    </form>`;
  const footer = `<button class="btn btn-soft" data-bs-dismiss="modal">Cancel</button>
    <button class="btn btn-primary" id="b-submit" form="ba-form" type="submit"><i data-lucide="save"></i>${isEdit ? 'Save changes' : 'Add account'}</button>`;
  const { el, close } = openModal({ title: isEdit ? 'Edit bank account' : 'Add bank account', body, footer, size: 'modal-lg' });
  const form = el.querySelector('#ba-form');
  form.scope.addEventListener('change', () => { el.querySelector('#b-comp-wrap').hidden = form.scope.value !== 'COMPETITION'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearFieldErrors(form);
    form.classList.add('was-validated');
    if (!form.checkValidity()) return;
    const payload = {
      bankName: form.bankName.value.trim(), accountName: form.accountName.value.trim(),
      accountNumber: form.accountNumber.value.trim(), label: form.label.value.trim(),
    };
    if (!isEdit) {
      payload.scope = form.scope.value;
      if (payload.scope === 'COMPETITION') payload.competitionId = form.competitionId.value;
    }
    await withBusy(el.querySelector('#b-submit'), async () => {
      try {
        if (isEdit) await callFn('bankAccountUpdate', { bankAccountId: b.id, ...payload });
        else await callFn('bankAccountCreate', payload);
        toast.success(isEdit ? 'Bank account updated.' : 'Bank account added.');
        close();
        load();
      } catch (err) {
        if (err.details && err.details.field && showFieldError(form, err.details.field, err.message)) return;
        toast.error(err);
      }
    }, 'Saving…');
  });
}
