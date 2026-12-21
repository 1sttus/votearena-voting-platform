import { requireAdmin } from '../core/auth.js';
import { db } from '../core/firebase.js';
import { callFn } from '../core/api.js';
import { mountShell, bootError } from '../admin/shell.js';
import { loadScopedCompetitions } from '../admin/scope.js';
import { uploadFieldHtml, bindUploadFields } from '../admin/uploadField.js';
import { html, raw, $, withBusy, showFieldError, clearFieldErrors } from '../ui/dom.js';
import {
  naira, number, formatDate, toLocalInput, competitionPhase, phaseBadge, VISIBILITY_LABEL, STATUS_LABEL,
} from '../ui/format.js';
import { loadingState, emptyState, errorState } from '../ui/states.js';
import { toast } from '../ui/toast.js';
import { openModal, confirmDialog } from '../ui/modal.js';
import { renderIcons } from '../../vendor/icons.js';
import { collection, doc, getDocs, query, where } from '../../vendor/firebase.js';

const PAGE_SIZE = 15;
let session;
let all = [];
let bankAccounts = [];
let page = 0;

/** Lifecycle actions offered per stored status, with the permission each needs (mirrors the server). */
const ACTIONS = {
  publish: { label: 'Publish', icon: 'globe', perm: 'competitions.publish', from: ['DRAFT'] },
  activate: { label: 'Open voting now', icon: 'play', perm: 'competitions.publish', from: ['SCHEDULED'] },
  unpublish: { label: 'Unpublish', icon: 'eye-off', perm: 'competitions.publish', from: ['SCHEDULED', 'ACTIVE'] },
  close: { label: 'Close voting', icon: 'square', perm: 'competitions.close', from: ['SCHEDULED', 'ACTIVE'] },
  complete: { label: 'Mark completed', icon: 'flag', perm: 'competitions.close', from: ['CLOSED'] },
  archive: { label: 'Archive', icon: 'archive', perm: 'competitions.archive', from: ['COMPLETED'] },
};
const CONFIRM = {
  publish: 'The competition becomes visible to the public. Voting opens automatically at the start date.',
  activate: 'Voting opens immediately, ahead of the scheduled start.',
  unpublish: 'The competition is hidden from the public and returns to draft. Only possible before any votes are submitted.',
  close: 'Voting stops immediately. Payments already submitted can still be verified.',
  complete: 'Final results are locked in. All pending payments must be resolved first.',
  archive: 'The competition is archived and becomes read-only.',
};

try {
  session = await requireAdmin();
  mountShell({ active: 'competitions', title: 'Competitions', session });
  if (!session.can('competitions.read')) {
    $('#va-page').innerHTML = emptyState('Not available', 'Your role cannot view competitions.', 'lock');
    renderIcons($('#va-page'));
  } else init();
} catch (err) {
  bootError(err);
}

function init() {
  $('#cmp-new').hidden = !session.can('competitions.create');
  $('#cmp-new').addEventListener('click', () => openForm(null));
  $('#cmp-refresh').addEventListener('click', load);
  $('#cmp-status').addEventListener('change', () => { page = 0; render(); });
  $('#cmp-search').addEventListener('input', () => { page = 0; render(); });
  $('#cmp-filters').addEventListener('submit', (e) => e.preventDefault());
  $('#cmp-next').addEventListener('click', () => { page += 1; render(); });
  $('#cmp-prev').addEventListener('click', () => { page -= 1; render(); });
  $('#cmp-rows').addEventListener('click', onAction);
  load();
  if (session.can('bank_accounts.read')) loadBankAccounts();
}

async function loadBankAccounts() {
  try {
    const snap = await getDocs(query(collection(db, 'bank_accounts'), where('status', '==', 'ACTIVE')));
    bankAccounts = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch { bankAccounts = []; }
}

async function load() {
  $('#cmp-rows').innerHTML = '';
  $('#cmp-state').innerHTML = loadingState('Loading competitions…');
  renderIcons($('#cmp-state'));
  try {
    all = await loadScopedCompetitions(session);
    render();
  } catch (err) {
    $('#cmp-state').innerHTML = errorState(err.message, 'cmp-retry');
    $('#cmp-retry')?.addEventListener('click', load);
    renderIcons($('#cmp-state'));
  }
}

function filtered() {
  const term = $('#cmp-search').value.trim().toLowerCase();
  const phase = $('#cmp-status').value;
  return all.filter((c) => (!term || c.title.toLowerCase().includes(term) || c.slug.includes(term))
    && (!phase || competitionPhase(c) === phase));
}

function render() {
  const rows = filtered();
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  page = Math.min(page, pages - 1);
  const slice = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  $('#cmp-rows').innerHTML = slice.map(rowHtml).join('');
  $('#cmp-state').innerHTML = slice.length ? '' : (all.length
    ? emptyState('No matching competitions', 'Try a different search or status.', 'search')
    : emptyState('No competitions yet', session.can('competitions.create') ? 'Create your first competition to get started.' : 'No competitions are assigned to you yet.', 'trophy'));
  $('#cmp-count').textContent = rows.length ? `Showing ${page * PAGE_SIZE + 1}–${page * PAGE_SIZE + slice.length} of ${rows.length}` : '';
  $('#cmp-prev').disabled = page === 0;
  $('#cmp-next').disabled = page >= pages - 1;
  renderIcons($('#va-page'));
}

function rowHtml(c) {
  const actions = Object.entries(ACTIONS).filter(([, a]) => a.from.includes(c.status) && session.can(a.perm));
  const canEdit = session.can('competitions.update') && !['COMPLETED', 'ARCHIVED'].includes(c.status);
  const canDelete = session.can('competitions.archive') && c.status === 'DRAFT';
  const thumb = c.logoUrl
    ? html`<img class="va-thumb" src="${c.logoUrl}" alt="" loading="lazy">`
    : html`<span class="va-thumb"><i data-lucide="trophy"></i></span>`;
  return html`<tr data-id="${c.id}">
    <td><div class="d-flex align-items-center gap-3">${raw(thumb)}<div class="min-w-0">
      <div class="va-row-title">${c.title}${c.featured ? raw(' <i data-lucide="star" class="text-warning" aria-label="Featured"></i>') : ''}</div>
      <div class="small text-muted text-truncate">/competition/${c.slug}</div></div></div></td>
    <td>${raw(phaseBadge(c))}${c.status === 'DRAFT' ? '' : raw(html`<div class="small text-muted mt-1">${STATUS_LABEL[c.status] || c.status}${c.isPublic ? ' · public' : ''}</div>`)}</td>
    <td class="small d-none d-lg-table-cell">${formatDate(c.startDate)} → ${formatDate(c.endDate)}</td>
    <td class="text-end d-none d-md-table-cell fw-semibold">${naira(c.pricePerVoteMinor)}</td>
    <td class="text-end d-none d-xl-table-cell">${number(c.contestantCount)}</td>
    <td class="text-end text-nowrap">
      ${c.isPublic ? raw(html`<a class="btn btn-soft btn-sm" href="/competition/${c.slug}" target="_blank" rel="noopener" aria-label="Open public page for ${c.title}" title="Public page"><i data-lucide="external-link"></i></a>`) : ''}
      <a class="btn btn-soft btn-sm" href="/admin/contestants?c=${c.id}" aria-label="Contestants of ${c.title}" title="Contestants"><i data-lucide="users"></i></a>
      ${canEdit ? raw(html`<button class="btn btn-soft btn-sm" data-action="edit" aria-label="Edit ${c.title}" title="Edit"><i data-lucide="pencil"></i></button>`) : ''}
      ${actions.length || canDelete ? raw(html`<div class="btn-group">
        <button class="btn btn-soft btn-sm dropdown-toggle" data-bs-toggle="dropdown" data-bs-popper-config='{"strategy":"fixed"}' aria-expanded="false" aria-label="More actions for ${c.title}">Status</button>
        <ul class="dropdown-menu dropdown-menu-end">
          ${actions.map(([k, a]) => raw(html`<li><button class="dropdown-item" data-action="${k}"><i data-lucide="${a.icon}"></i> ${a.label}</button></li>`))}
          ${canDelete ? raw(html`<li><hr class="dropdown-divider"></li><li><button class="dropdown-item text-danger" data-action="delete"><i data-lucide="trash-2"></i> Delete draft</button></li>`) : ''}
        </ul></div>`) : ''}
    </td></tr>`;
}

async function onAction(e) {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const c = all.find((x) => x.id === btn.closest('tr').dataset.id);
  if (!c) return;
  const action = btn.dataset.action;
  if (action === 'edit') return openForm(c);
  if (action === 'delete') {
    const { confirmed } = await confirmDialog({
      title: `Delete “${c.title}”?`, message: 'Only drafts without contestants or submissions can be deleted. This cannot be undone.', confirmText: 'Delete', danger: true,
    });
    if (!confirmed) return;
    try {
      await callFn('competitionDelete', { competitionId: c.id });
      toast.success('Competition deleted.');
      load();
    } catch (err) { toast.error(err); }
    return;
  }
  const a = ACTIONS[action];
  const { confirmed } = await confirmDialog({
    title: `${a.label}: ${c.title}`, message: CONFIRM[action], confirmText: a.label, danger: ['close', 'unpublish', 'archive'].includes(action),
  });
  if (!confirmed) return;
  try {
    const res = await callFn('competitionSetStatus', { competitionId: c.id, action });
    toast.success(`Status is now ${STATUS_LABEL[res.status] || res.status}.`);
    (res.warnings || []).forEach((w) => toast.warning(w));
    load();
  } catch (err) { toast.error(err); }
}

function openForm(existing) {
  const isEdit = Boolean(existing);
  const c = existing || {
    gracePeriodHours: 24, pricePerVoteMinor: 10000, minVoteQuantity: 1, maxVoteQuantity: 10000, resultVisibility: 'LIVE_LEADERBOARD', categories: [],
  };
  const phase = isEdit ? competitionPhase(c) : 'DRAFT';
  const moneyLocked = ['OPEN', 'CLOSED'].includes(phase);
  const lock = moneyLocked ? raw('disabled') : '';
  const canBank = session.can('bank_accounts.manage');
  const body = html`
    <form id="cmp-form" novalidate>
      <div class="row g-3">
        <div class="col-md-7"><label class="form-label" for="c-title">Title</label>
          <input class="form-control" id="c-title" name="title" required minlength="3" maxlength="120" value="${c.title || ''}">
          <div class="invalid-feedback">Enter a title (3–120 characters).</div></div>
        <div class="col-md-5"><label class="form-label" for="c-slug">Public URL</label>
          <div class="input-group"><span class="input-group-text small">/competition/</span>
          <input class="form-control" id="c-slug" name="slug" maxlength="80" pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="auto" value="${c.slug || ''}"></div>
          <div class="form-text">Lowercase letters, numbers and dashes. Leave blank to generate.</div></div>
        <div class="col-12"><label class="form-label" for="c-desc">Description</label>
          <textarea class="form-control" id="c-desc" name="description" rows="4" maxlength="5000">${c.description || ''}</textarea></div>

        <div class="col-12"><div class="va-section-title mt-0">Voting window</div>
          ${moneyLocked ? raw('<div class="alert alert-warning small py-2 mb-0"><i data-lucide="lock"></i> Voting has started: price, quantity limits and start date are locked.</div>') : ''}</div>
        <div class="col-md-5"><label class="form-label" for="c-start">Voting starts</label>
          <input class="form-control" type="datetime-local" id="c-start" name="startDate" required value="${toLocalInput(c.startDate)}" ${lock}></div>
        <div class="col-md-5"><label class="form-label" for="c-end">Voting ends</label>
          <input class="form-control" type="datetime-local" id="c-end" name="endDate" required value="${toLocalInput(c.endDate)}"></div>
        <div class="col-md-2"><label class="form-label" for="c-grace">Grace (hours)</label>
          <input class="form-control" type="number" id="c-grace" name="gracePeriodHours" min="0" max="720" step="1" required value="${c.gracePeriodHours ?? 24}"></div>
        <div class="col-12 form-text mt-1">Times are in your local time zone. The grace period lets voters who already submitted upload payment proof after voting ends.</div>

        <div class="col-12"><div class="va-section-title">Pricing</div></div>
        <div class="col-md-4"><label class="form-label" for="c-price">Price per vote (₦)</label>
          <input class="form-control" type="number" id="c-price" name="price" min="1" max="10000000" step="0.01" required value="${(c.pricePerVoteMinor || 0) / 100}" ${lock}></div>
        <div class="col-6 col-md-4"><label class="form-label" for="c-min">Minimum votes</label>
          <input class="form-control" type="number" id="c-min" name="minVoteQuantity" min="1" max="100000" step="1" required value="${c.minVoteQuantity ?? 1}" ${lock}></div>
        <div class="col-6 col-md-4"><label class="form-label" for="c-max">Maximum votes</label>
          <input class="form-control" type="number" id="c-max" name="maxVoteQuantity" min="1" max="100000" step="1" required value="${c.maxVoteQuantity ?? 10000}" ${lock}></div>

        <div class="col-12"><div class="va-section-title">Display</div></div>
        <div class="col-md-6"><label class="form-label" for="c-vis">Public results</label>
          <select class="form-select" id="c-vis" name="resultVisibility">${Object.entries(VISIBILITY_LABEL).map(([k, l]) => raw(html`<option value="${k}" ${k === c.resultVisibility ? raw('selected') : ''}>${l}</option>`))}</select></div>
        <div class="col-md-6"><label class="form-label" for="c-cats">Categories</label>
          <input class="form-control" id="c-cats" name="categories" maxlength="1200" placeholder="e.g. Pageant, Talent" value="${(c.categories || []).join(', ')}">
          <div class="form-text">Optional, comma-separated.</div></div>
        ${canBank ? raw(html`<div class="col-md-6"><label class="form-label" for="c-bank">Payment account</label>
          <select class="form-select" id="c-bank" name="bankAccountId"><option value="">Platform default account</option>
          ${bankAccounts.map((b) => raw(html`<option value="${b.id}" ${b.id === c.bankAccountId ? raw('selected') : ''}>${b.bankName} · ${b.accountNumber} (${b.label || b.accountName})</option>`))}</select>
          <div class="form-text">Used when Platform Settings are set to per-competition accounts.</div></div>`) : ''}
        <div class="col-md-6 d-flex align-items-end"><div class="form-check form-switch mb-2">
          <input class="form-check-input" type="checkbox" role="switch" id="c-featured" name="featured" ${c.featured ? raw('checked') : ''}>
          <label class="form-check-label" for="c-featured">Feature on the homepage</label></div></div>
        <div class="col-md-6">${raw(uploadFieldHtml({ name: 'logo', label: 'Logo (square)', url: c.logoUrl }))}</div>
        <div class="col-md-6">${raw(uploadFieldHtml({ name: 'banner', label: 'Banner (wide)', url: c.bannerUrl }))}</div>
      </div>
    </form>`;
  const footer = `<button class="btn btn-soft" data-bs-dismiss="modal">Cancel</button>
    <button class="btn btn-primary" id="c-submit" form="cmp-form" type="submit"><i data-lucide="${isEdit ? 'save' : 'plus'}"></i>${isEdit ? 'Save changes' : 'Create competition'}</button>`;
  const { el, close } = openModal({ title: isEdit ? `Edit ${c.title}` : 'New competition', body, footer, size: 'modal-xl', staticBackdrop: true });
  const form = el.querySelector('#cmp-form');
  const uploads = bindUploadFields(form);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearFieldErrors(form);
    form.classList.add('was-validated');
    if (!form.checkValidity()) return;
    const f = form.elements;
    const startIso = new Date(f.startDate.value).toISOString();
    const endIso = new Date(f.endDate.value).toISOString();
    if (new Date(endIso) <= new Date(startIso)) { showFieldError(form, 'endDate', 'The end must be after the start.'); return; }
    if (Number(f.minVoteQuantity.value) > Number(f.maxVoteQuantity.value)) { showFieldError(form, 'maxVoteQuantity', 'Must be at least the minimum.'); return; }
    const full = {
      title: f.title.value.trim(),
      description: f.description.value.trim(),
      startDate: startIso,
      endDate: endIso,
      gracePeriodHours: Number(f.gracePeriodHours.value),
      pricePerVoteMinor: Math.round(Number(f.price.value) * 100),
      minVoteQuantity: Number(f.minVoteQuantity.value),
      maxVoteQuantity: Number(f.maxVoteQuantity.value),
      resultVisibility: f.resultVisibility.value,
      categories: f.categories.value.split(',').map((s) => s.trim()).filter(Boolean),
      featured: f.featured.checked,
    };
    if (f.slug.value.trim()) full.slug = f.slug.value.trim();
    if (canBank) full.bankAccountId = f.bankAccountId.value || null;

    // When editing, send only what changed (locked fields stay untouched).
    let payload = full;
    if (isEdit) {
      payload = {};
      const same = (k, v) => {
        if (k === 'startDate' || k === 'endDate') return toLocalInput(c[k]) === f[k].value;
        if (k === 'categories') return JSON.stringify(c.categories || []) === JSON.stringify(v);
        if (k === 'bankAccountId') return (c.bankAccountId || null) === v;
        if (k === 'featured') return Boolean(c.featured) === v;
        return c[k] === v;
      };
      Object.entries(full).forEach(([k, v]) => { if (!same(k, v)) payload[k] = v; });
      if (moneyLocked) ['startDate', 'pricePerVoteMinor', 'minVoteQuantity', 'maxVoteQuantity'].forEach((k) => delete payload[k]);
    }

    await withBusy(el.querySelector('#c-submit'), async () => {
      try {
        const competitionId = isEdit ? c.id : doc(collection(db, 'competitions')).id;
        const prefix = `competitions/${competitionId}/branding/`;
        const [logoPath, bannerPath] = [await uploads.upload('logo', prefix), await uploads.upload('banner', prefix)];
        if (logoPath) payload.logoPath = logoPath;
        if (bannerPath) payload.bannerPath = bannerPath;
        if (isEdit && !Object.keys(payload).length) { close(); toast.success('No changes to save.'); return; }
        if (isEdit) await callFn('competitionUpdate', { competitionId, ...payload });
        else await callFn('competitionCreate', { competitionId, ...payload });
        toast.success(isEdit ? 'Competition updated.' : 'Competition created as a draft. Add contestants, then publish it.');
        close();
        load();
      } catch (err) {
        const field = err.details && err.details.field;
        const map = { pricePerVoteMinor: 'price', logo: null, banner: null };
        if (field && showFieldError(form, map[field] === undefined ? field : map[field] || '', err.message)) return;
        toast.error(err);
      }
    }, isEdit ? 'Saving…' : 'Creating…');
  });
}
