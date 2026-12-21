import { requireAdmin } from '../core/auth.js';
import { db } from '../core/firebase.js';
import { callFn } from '../core/api.js';
import { mountShell, bootError } from '../admin/shell.js';
import { loadScopedCompetitions } from '../admin/scope.js';
import { uploadFieldHtml, bindUploadFields } from '../admin/uploadField.js';
import { html, raw, $, initials, withBusy, showFieldError, clearFieldErrors } from '../ui/dom.js';
import { number, SOCIAL_META, PHASE_LABEL, competitionPhase } from '../ui/format.js';
import { loadingState, emptyState, errorState } from '../ui/states.js';
import { toast } from '../ui/toast.js';
import { openModal, confirmDialog } from '../ui/modal.js';
import { renderIcons } from '../../vendor/icons.js';
import { collection, doc, getDocs, query, where, orderBy, limit } from '../../vendor/firebase.js';

const PAGE_SIZE = 20;
const STATUS_BADGE = { ACTIVE: 'va-badge-emerald', INACTIVE: 'va-badge-gold', ARCHIVED: 'va-badge-muted' };
const STATUS_TEXT = { ACTIVE: 'Active', INACTIVE: 'Inactive', ARCHIVED: 'Archived' };
let session;
let competitions = [];
let competition = null;
let rows = [];
let page = 0;

try {
  session = await requireAdmin();
  mountShell({ active: 'contestants', title: 'Contestants', session });
  if (!session.can('contestants.read')) {
    $('#va-page').innerHTML = emptyState('Not available', 'Your role cannot view contestants.', 'lock');
    renderIcons($('#va-page'));
  } else await init();
} catch (err) {
  bootError(err);
}

function editable() {
  return Boolean(competition) && session.can('contestants.manage') && !['COMPLETED', 'ARCHIVED'].includes(competition.status);
}

async function init() {
  competitions = await loadScopedCompetitions(session);
  const sel = $('#ct-comp');
  if (!competitions.length) {
    $('#ct-state').innerHTML = emptyState('No competitions', 'Create a competition first, or ask a Super Administrator to assign one to you.', 'trophy');
    sel.disabled = true;
    renderIcons($('#ct-state'));
    return;
  }
  competitions.forEach((c) => sel.add(new Option(`${c.title} — ${PHASE_LABEL[competitionPhase(c)]}`, c.id)));
  const wanted = new URLSearchParams(location.search).get('c');
  if (wanted && competitions.some((c) => c.id === wanted)) sel.value = wanted;
  sel.addEventListener('change', () => {
    history.replaceState(null, '', `?c=${encodeURIComponent(sel.value)}`);
    load();
  });
  $('#ct-search').addEventListener('input', () => { page = 0; render(); });
  $('#ct-status').addEventListener('change', () => { page = 0; render(); });
  $('#ct-filters').addEventListener('submit', (e) => e.preventDefault());
  $('#ct-next').addEventListener('click', () => { page += 1; render(); });
  $('#ct-prev').addEventListener('click', () => { page -= 1; render(); });
  $('#ct-new').addEventListener('click', () => openForm(null));
  $('#ct-rows').addEventListener('click', onAction);
  load();
}

async function load() {
  competition = competitions.find((c) => c.id === $('#ct-comp').value);
  $('#ct-new').hidden = !editable();
  $('#ct-rows').innerHTML = '';
  $('#ct-state').innerHTML = loadingState('Loading contestants…');
  renderIcons($('#ct-state'));
  try {
    const snap = await getDocs(query(collection(db, 'contestants'), where('competitionId', '==', competition.id), orderBy('contestantNumber'), limit(1000)));
    rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    page = 0;
    render();
  } catch (err) {
    $('#ct-state').innerHTML = errorState(err.message, 'ct-retry');
    $('#ct-retry')?.addEventListener('click', load);
    renderIcons($('#ct-state'));
  }
}

function render() {
  const term = $('#ct-search').value.trim().toLowerCase();
  const status = $('#ct-status').value;
  const list = rows.filter((r) => (!status || r.status === status)
    && (!term || r.fullName.toLowerCase().includes(term) || String(r.contestantNumber) === term));
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  page = Math.min(page, pages - 1);
  const slice = list.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  $('#ct-rows').innerHTML = slice.map(rowHtml).join('');
  $('#ct-state').innerHTML = slice.length ? '' : (rows.length
    ? emptyState('No matching contestants', 'Try a different search or status.', 'search')
    : emptyState('No contestants yet', editable() ? 'Add the first contestant to this competition.' : 'This competition has no contestants.', 'users'));
  $('#ct-count').textContent = list.length ? `Showing ${page * PAGE_SIZE + 1}–${page * PAGE_SIZE + slice.length} of ${list.length}` : '';
  $('#ct-prev').disabled = page === 0;
  $('#ct-next').disabled = page >= pages - 1;
  renderIcons($('#va-page'));
}

function rowHtml(k) {
  const photo = k.photoUrl ? html`<img class="va-thumb" src="${k.photoUrl}" alt="" loading="lazy">` : html`<span class="va-thumb">${initials(k.fullName)}</span>`;
  const can = editable();
  const btn = (action, icon, label, cls = 'btn-soft') => raw(html`<button class="btn ${cls} btn-sm" data-action="${action}" aria-label="${label} ${k.fullName}" title="${label}"><i data-lucide="${icon}"></i></button>`);
  return html`<tr data-id="${k.id}">
    <td class="text-center fw-bold">${k.contestantNumber}</td>
    <td><div class="d-flex align-items-center gap-3">${raw(photo)}<div class="min-w-0"><div class="va-row-title">${k.fullName}${k.featured ? raw(' <i data-lucide="star" class="text-warning" aria-label="Featured"></i>') : ''}</div>
      <div class="small text-muted text-truncate">${k.slug}</div></div></div></td>
    <td><span class="va-badge va-badge-dot ${STATUS_BADGE[k.status] || 'va-badge-muted'}">${STATUS_TEXT[k.status] || k.status}</span></td>
    <td class="text-end d-none d-md-table-cell fw-semibold">${number(k.approvedVoteTotal)}</td>
    <td class="small d-none d-lg-table-cell">${k.category || '—'}</td>
    <td class="text-end text-nowrap">
      ${competition.isPublic && k.status === 'ACTIVE' ? raw(html`<a class="btn btn-soft btn-sm" href="/competition/${competition.slug}/contestant/${k.slug}" target="_blank" rel="noopener" title="Public profile" aria-label="Public profile of ${k.fullName}"><i data-lucide="external-link"></i></a>`) : ''}
      ${can ? btn('edit', 'pencil', 'Edit') : ''}
      ${can && k.status === 'ACTIVE' ? btn('INACTIVE', 'circle-slash', 'Deactivate') : ''}
      ${can && k.status === 'INACTIVE' ? btn('ACTIVE', 'user-check', 'Activate') : ''}
      ${can && k.status !== 'ARCHIVED' ? btn('ARCHIVED', 'archive', 'Archive') : ''}
      ${can && k.status === 'ARCHIVED' ? btn('INACTIVE', 'rotate-ccw', 'Restore as inactive') : ''}
      ${can && !(k.approvedVoteTotal > 0) ? btn('delete', 'trash-2', 'Delete', 'btn-soft-danger') : ''}
    </td></tr>`;
}

async function onAction(e) {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const k = rows.find((r) => r.id === btn.closest('tr').dataset.id);
  if (!k) return;
  const action = btn.dataset.action;
  if (action === 'edit') return openForm(k);
  if (action === 'delete') {
    const { confirmed } = await confirmDialog({
      title: `Delete ${k.fullName}?`, message: 'Only contestants with no votes and no vote submissions can be deleted. Otherwise, archive them.', confirmText: 'Delete', danger: true,
    });
    if (!confirmed) return;
    try { await callFn('contestantDelete', { contestantId: k.id }); toast.success('Contestant deleted.'); load(); } catch (err) { toast.error(err); }
    return;
  }
  const messages = {
    INACTIVE: k.status === 'ARCHIVED' ? 'The contestant is restored as inactive (still hidden from voters).' : 'The contestant is hidden from the public and cannot receive new votes. Existing votes are kept.',
    ACTIVE: 'The contestant becomes visible and can receive votes.',
    ARCHIVED: 'The contestant is archived and hidden. Their vote history is kept.',
  };
  const { confirmed } = await confirmDialog({ title: `${btn.title}: ${k.fullName}`, message: messages[action], confirmText: btn.title, danger: action !== 'ACTIVE' });
  if (!confirmed) return;
  try {
    await callFn('contestantSetStatus', { contestantId: k.id, status: action });
    toast.success(`${k.fullName} is now ${STATUS_TEXT[action].toLowerCase()}.`);
    load();
  } catch (err) { toast.error(err); }
}

function openForm(existing) {
  const isEdit = Boolean(existing);
  const k = existing || { contestantNumber: (rows.reduce((m, r) => Math.max(m, r.contestantNumber), 0) || 0) + 1, socialLinks: {} };
  const cats = competition.categories || [];
  const body = html`
    <form id="ct-form" novalidate>
      <div class="row g-3">
        <div class="col-md-3"><label class="form-label" for="k-num">Number</label>
          <input class="form-control" type="number" id="k-num" name="contestantNumber" min="1" max="99999" step="1" required value="${k.contestantNumber}">
          <div class="invalid-feedback">A unique number from 1 to 99999.</div></div>
        <div class="col-md-9"><label class="form-label" for="k-name">Full name</label>
          <input class="form-control" id="k-name" name="fullName" required minlength="2" maxlength="100" value="${k.fullName || ''}">
          <div class="invalid-feedback">Enter a name (2–100 characters).</div></div>
        ${cats.length ? raw(html`<div class="col-md-6"><label class="form-label" for="k-cat">Category</label>
          <select class="form-select" id="k-cat" name="category"><option value="">None</option>${cats.map((c) => raw(html`<option ${c === k.category ? raw('selected') : ''}>${c}</option>`))}</select></div>`) : ''}
        <div class="col-md-6 d-flex align-items-end"><div class="form-check form-switch mb-2">
          <input class="form-check-input" type="checkbox" role="switch" id="k-feat" name="featured" ${k.featured ? raw('checked') : ''}>
          <label class="form-check-label" for="k-feat">Featured contestant</label></div></div>
        <div class="col-12"><label class="form-label" for="k-bio">Biography</label>
          <textarea class="form-control" id="k-bio" name="biography" rows="4" maxlength="3000">${k.biography || ''}</textarea></div>
        <div class="col-12">${raw(uploadFieldHtml({ name: 'photo', label: 'Photo', url: k.photoUrl }))}</div>
        <div class="col-12"><div class="va-section-title mt-1">Social links (optional)</div></div>
        ${Object.entries(SOCIAL_META).map(([key, m]) => raw(html`<div class="col-md-6"><label class="form-label" for="k-s-${key}">${m.label}</label>
          <input class="form-control" type="url" id="k-s-${key}" name="social_${key}" maxlength="300" placeholder="https://" value="${(k.socialLinks || {})[key] || ''}"></div>`))}
      </div>
    </form>`;
  const footer = `<button class="btn btn-soft" data-bs-dismiss="modal">Cancel</button>
    <button class="btn btn-primary" id="k-submit" form="ct-form" type="submit"><i data-lucide="${isEdit ? 'save' : 'user-plus'}"></i>${isEdit ? 'Save changes' : 'Add contestant'}</button>`;
  const { el, close } = openModal({ title: isEdit ? `Edit ${k.fullName}` : `Add contestant · ${competition.title}`, body, footer, size: 'modal-lg', staticBackdrop: true });
  const form = el.querySelector('#ct-form');
  const uploads = bindUploadFields(form, { maxSize: 1200 });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearFieldErrors(form);
    form.classList.add('was-validated');
    if (!form.checkValidity()) return;
    const f = form.elements;
    const socialLinks = {};
    Object.keys(SOCIAL_META).forEach((key) => { const v = f[`social_${key}`].value.trim(); if (v) socialLinks[key] = v; });
    const full = {
      contestantNumber: Number(f.contestantNumber.value),
      fullName: f.fullName.value.trim(),
      biography: f.biography.value.trim(),
      featured: f.featured.checked,
      socialLinks,
    };
    if (f.category) full.category = f.category.value;
    let payload = full;
    if (isEdit) {
      payload = {};
      Object.entries(full).forEach(([key, v]) => {
        const before = key === 'socialLinks' ? JSON.stringify(k.socialLinks || {}) : key === 'featured' ? Boolean(k.featured) : key === 'category' ? (k.category || '') : k[key] ?? '';
        if ((key === 'socialLinks' ? JSON.stringify(v) : v) !== before) payload[key] = v;
      });
    }
    await withBusy(el.querySelector('#k-submit'), async () => {
      try {
        const contestantId = isEdit ? k.id : doc(collection(db, 'contestants')).id;
        const photoPath = await uploads.upload('photo', `contestants/${competition.id}/${contestantId}/`);
        if (photoPath) payload.photoPath = photoPath;
        if (isEdit && !Object.keys(payload).length) { close(); toast.success('No changes to save.'); return; }
        if (isEdit) await callFn('contestantUpdate', { contestantId, ...payload });
        else await callFn('contestantCreate', { competitionId: competition.id, contestantId, ...payload });
        toast.success(isEdit ? 'Contestant updated.' : `${full.fullName} added.`);
        close();
        load();
      } catch (err) {
        const field = err.details && err.details.field;
        if (field && showFieldError(form, field.startsWith('socialLinks.') ? `social_${field.split('.')[1]}` : field, err.message)) return;
        toast.error(err);
      }
    }, isEdit ? 'Saving…' : 'Adding…');
  });
}
