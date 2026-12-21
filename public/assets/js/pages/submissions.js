import { requireAdmin } from '../core/auth.js';
import { db, storage } from '../core/firebase.js';
import { mountShell, bootError } from '../admin/shell.js';
import { loadScopedCompetitions, scopeConstraint } from '../admin/scope.js';
import { html, raw, $, formatDateTime, relativeTime } from '../ui/dom.js';
import { naira, number, submissionBadge } from '../ui/format.js';
import { loadingState, emptyState, errorState } from '../ui/states.js';
import { toast } from '../ui/toast.js';
import { openModal } from '../ui/modal.js';
import { renderIcons } from '../../vendor/icons.js';
import {
  collection, query, where, orderBy, limit, startAfter, getDocs, storageRef, getDownloadURL,
} from '../../vendor/firebase.js';

const PAGE_SIZE = 25;
let session;
const state = { cursors: [null], page: 0, rows: [] };

try {
  session = await requireAdmin();
  mountShell({ active: 'submissions', title: 'Voting Submissions', session });
  if (!session.can('submissions.read')) {
    $('#va-page').innerHTML = emptyState('Not available', 'Your role cannot view vote submissions.', 'lock');
    renderIcons($('#va-page'));
  } else await init();
} catch (err) {
  bootError(err);
}

async function init() {
  const sel = $('#sub-comp');
  sel.add(new Option(session.admin.allCompetitions ? 'All competitions' : 'All assigned competitions', ''));
  const comps = await loadScopedCompetitions(session).catch(() => []);
  comps.forEach((c) => sel.add(new Option(c.title, c.id)));
  const params = new URLSearchParams(location.search);
  if (params.get('c')) sel.value = params.get('c');
  if (params.get('status')) $('#sub-status').value = params.get('status');
  sel.addEventListener('change', reset);
  $('#sub-status').addEventListener('change', reset);
  $('#sub-filters').addEventListener('submit', (e) => e.preventDefault());
  $('#sub-refresh').addEventListener('click', () => loadPage(state.page));
  $('#sub-next').addEventListener('click', () => loadPage(state.page + 1));
  $('#sub-prev').addEventListener('click', () => loadPage(state.page - 1));
  $('#sub-rows').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr && e.target.closest('[data-action="view"]')) showDetail(state.rows.find((r) => r.id === tr.dataset.id));
  });
  reset();
}

function reset() { state.cursors = [null]; loadPage(0); }

async function loadPage(page) {
  const box = $('#sub-state');
  $('#sub-rows').innerHTML = '';
  box.innerHTML = loadingState('Loading submissions…');
  renderIcons(box);
  $('#sub-next').disabled = true;
  $('#sub-prev').disabled = true;
  try {
    const status = $('#sub-status').value;
    const cons = [...scopeConstraint(session, $('#sub-comp').value)];
    if (status) cons.push(where('status', '==', status));
    cons.push(orderBy('createdAt', 'desc'));
    const cursor = state.cursors[page];
    const snap = await getDocs(query(collection(db, 'voting_submissions'), ...cons, ...(cursor ? [startAfter(cursor)] : []), limit(PAGE_SIZE + 1)));
    const docs = snap.docs.slice(0, PAGE_SIZE);
    const more = snap.docs.length > PAGE_SIZE;
    if (more) state.cursors[page + 1] = docs[docs.length - 1];
    state.page = page;
    state.rows = docs.map((d) => ({ id: d.id, ...d.data() }));
    $('#sub-rows').innerHTML = state.rows.map(rowHtml).join('');
    box.innerHTML = state.rows.length ? '' : emptyState('No submissions found', 'Submissions appear here as soon as voters start voting.', 'receipt');
    $('#sub-count').textContent = state.rows.length ? `Showing ${page * PAGE_SIZE + 1}–${page * PAGE_SIZE + state.rows.length}` : '';
    $('#sub-next').disabled = !more;
    $('#sub-prev').disabled = page === 0;
  } catch (err) {
    box.innerHTML = errorState(err.message, 'sub-retry');
    $('#sub-retry')?.addEventListener('click', () => loadPage(page));
  }
  renderIcons($('#va-page'));
}

function rowHtml(s) {
  return html`<tr data-id="${s.id}">
    <td class="va-mono small fw-bold">${s.paymentReference}</td>
    <td><div class="fw-semibold">${s.voter?.fullName || '—'}</div><div class="small text-muted">${s.voter?.phone || ''}</div></td>
    <td class="d-none d-md-table-cell"><div>${s.contestantName} <span class="small text-muted">#${s.contestantNumber}</span></div><div class="small text-muted text-truncate" style="max-width:16rem">${s.competitionTitle}</div></td>
    <td class="text-end">${number(s.voteQuantity)}</td>
    <td class="text-end fw-bold">${naira(s.amountMinor)}</td>
    <td>${raw(submissionBadge(s.status))}</td>
    <td class="small text-muted d-none d-xl-table-cell" title="${formatDateTime(s.createdAt)}">${relativeTime(s.createdAt)}</td>
    <td class="text-end"><button class="btn btn-soft btn-sm" data-action="view" aria-label="View submission ${s.paymentReference}"><i data-lucide="eye"></i><span class="d-none d-xxl-inline">View</span></button></td>
  </tr>`;
}

function showDetail(s) {
  if (!s) return;
  const kv = (k, v) => raw(html`<dt>${k}</dt><dd>${v ?? '—'}</dd>`);
  const bank = s.bankAccountSnapshot || {};
  const body = html`
    <div class="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-2">
      <div><div class="small text-muted">Payment reference</div><div class="va-ref va-mono">${s.paymentReference}</div></div>
      ${raw(submissionBadge(s.status))}
    </div>
    <div class="va-section-title">Vote</div>
    <dl class="va-kv">${kv('Competition', s.competitionTitle)}${kv('Contestant', `#${s.contestantNumber} ${s.contestantName}`)}${kv('Votes', number(s.voteQuantity))}
      ${kv('Price per vote', naira(s.pricePerVoteMinor))}${kv('Amount due', naira(s.amountMinor))}${kv('Created', formatDateTime(s.createdAt))}${kv('Pay by', formatDateTime(s.paymentDueBy))}</dl>
    <div class="va-section-title">Voter</div>
    <dl class="va-kv">${kv('Name', s.voter?.fullName)}${kv('Phone', s.voter?.phone)}${kv('Email', s.voter?.email || '—')}</dl>
    <div class="va-section-title">Payment</div>
    <dl class="va-kv">${kv('Paid into', bank.bankName ? `${bank.bankName} · ${bank.accountNumber} (${bank.accountName})` : '—')}
      ${kv('Bank transaction ref.', s.bankTransactionReference || 'Not yet submitted')}${kv('Payer name', s.payerName || '—')}${kv('Proof submitted', formatDateTime(s.submittedAt))}
      ${s.rejectionReason ? kv('Rejection reason', s.rejectionReason) : ''}</dl>
    <div id="sub-receipt" class="mt-3">${s.receiptPath ? raw('<span class="small text-muted">Loading receipt…</span>') : raw('<span class="small text-muted">No receipt uploaded.</span>')}</div>
    <div class="alert alert-info small mt-3 mb-0 d-flex gap-2"><i data-lucide="info"></i><div>Payment approval and rejection are handled in the Payment Verification Centre (next release). Votes are never credited from this screen.</div></div>`;
  const { el } = openModal({ title: 'Submission details', body, footer: '<button class="btn btn-soft" data-bs-dismiss="modal">Close</button>', size: 'modal-lg' });
  if (s.receiptPath) {
    getDownloadURL(storageRef(storage, s.receiptPath)).then((url) => {
      const isPdf = /\.pdf$/i.test(s.receiptPath);
      el.querySelector('#sub-receipt').innerHTML = isPdf
        ? html`<a class="btn btn-soft" href="${url}" target="_blank" rel="noopener"><i data-lucide="file-text"></i>Open PDF receipt</a>`
        : html`<a href="${url}" target="_blank" rel="noopener" title="Open full size"><img src="${url}" alt="Payment receipt" class="img-fluid rounded border" style="max-height:22rem"></a>`;
      renderIcons(el);
    }).catch((err) => { el.querySelector('#sub-receipt').textContent = 'Receipt could not be loaded.'; toast.error(err.message); });
  }
}
