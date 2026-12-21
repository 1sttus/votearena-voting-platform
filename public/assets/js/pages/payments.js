/**
 * Payment Verification Centre: queue of submitted payment proofs (oldest first) and the review dialog.
 * The browser never decides anything: approve/reject/flag are callables that re-check permission,
 * scope, status, amount and bank-reference uniqueness inside one server transaction.
 */
import { requireAdmin } from '../core/auth.js';
import { db } from '../core/firebase.js';
import { callFn } from '../core/api.js';
import { mountShell, bootError } from '../admin/shell.js';
import { loadScopedCompetitions, scopeConstraint } from '../admin/scope.js';
import { submissionDetailHtml, receiptSlotHtml, loadReceipt } from '../admin/submissionView.js';
import { html, raw, $, $$, formatDateTime, relativeTime, withBusy } from '../ui/dom.js';
import { naira, number } from '../ui/format.js';
import { loadingState, emptyState, errorState } from '../ui/states.js';
import { toast } from '../ui/toast.js';
import { openModal, confirmDialog } from '../ui/modal.js';
import { renderIcons } from '../../vendor/icons.js';
import {
  collection, query, where, orderBy, limit, startAfter, getDocs, getCountFromServer, doc, getDoc,
} from '../../vendor/firebase.js';

const PAGE_SIZE = 25;
let session;
const state = { cursors: [null], page: 0, rows: [] };
const queue = () => $('input[name="pv-queue"]:checked').value;

try {
  session = await requireAdmin();
  mountShell({ active: 'payments', title: 'Payment Verification', session });
  if (!session.can('payments.verify')) {
    $('#va-page').innerHTML = emptyState('Not available', 'Your role cannot verify payments.', 'lock');
    renderIcons($('#va-page'));
  } else await init();
} catch (err) {
  bootError(err);
}

async function init() {
  const sel = $('#pv-comp');
  sel.add(new Option(session.admin.allCompetitions ? 'All competitions' : 'All assigned competitions', ''));
  const comps = await loadScopedCompetitions(session).catch(() => []);
  comps.forEach((c) => sel.add(new Option(c.title, c.id)));
  const params = new URLSearchParams(location.search);
  if (params.get('c')) sel.value = params.get('c');
  if (params.get('queue') === 'FLAGGED') $('#pv-q-flagged').checked = true;
  sel.addEventListener('change', reset);
  $$('input[name="pv-queue"]').forEach((r) => r.addEventListener('change', reset));
  $('#pv-filters').addEventListener('submit', (e) => e.preventDefault());
  $('#pv-refresh').addEventListener('click', reset);
  $('#pv-next').addEventListener('click', () => loadPage(state.page + 1));
  $('#pv-prev').addEventListener('click', () => loadPage(state.page - 1));
  $('#pv-rows').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr && e.target.closest('[data-action="review"]')) review(state.rows.find((r) => r.id === tr.dataset.id));
  });
  reset();
  const wanted = params.get('s');
  if (wanted) openById(wanted);
}

function reset() { state.cursors = [null]; loadPage(0); loadCounts(); }

async function loadCounts() {
  const scope = scopeConstraint(session, $('#pv-comp').value);
  for (const [status, id] of [['PENDING', '#pv-n-pending'], ['FLAGGED', '#pv-n-flagged']]) {
    getCountFromServer(query(collection(db, 'voting_submissions'), ...scope, where('status', '==', status)))
      .then((snap) => { $(id).textContent = number(snap.data().count); })
      .catch(() => { $(id).textContent = '?'; });
  }
}

async function loadPage(page) {
  const box = $('#pv-state');
  $('#pv-rows').innerHTML = '';
  box.innerHTML = loadingState('Loading payments…');
  renderIcons(box);
  $('#pv-next').disabled = true;
  $('#pv-prev').disabled = true;
  try {
    const cons = [...scopeConstraint(session, $('#pv-comp').value), where('status', '==', queue()), orderBy('submittedAt', 'asc')];
    const cursor = state.cursors[page];
    const snap = await getDocs(query(collection(db, 'voting_submissions'), ...cons, ...(cursor ? [startAfter(cursor)] : []), limit(PAGE_SIZE + 1)));
    const docs = snap.docs.slice(0, PAGE_SIZE);
    const more = snap.docs.length > PAGE_SIZE;
    if (more) state.cursors[page + 1] = docs[docs.length - 1];
    state.page = page;
    state.rows = docs.map((d) => ({ id: d.id, ...d.data() }));
    $('#pv-rows').innerHTML = state.rows.map(rowHtml).join('');
    box.innerHTML = state.rows.length ? '' : (queue() === 'PENDING'
      ? emptyState('All caught up', 'No payments are waiting for verification.', 'circle-check')
      : emptyState('Nothing flagged', 'Payments you flag for investigation appear here.', 'flag'));
    $('#pv-count').textContent = state.rows.length ? `Showing ${page * PAGE_SIZE + 1}–${page * PAGE_SIZE + state.rows.length}, oldest first` : '';
    $('#pv-next').disabled = !more;
    $('#pv-prev').disabled = page === 0;
  } catch (err) {
    box.innerHTML = errorState(err.message, 'pv-retry');
    $('#pv-retry')?.addEventListener('click', () => loadPage(page));
  }
  renderIcons($('#va-page'));
}

function rowHtml(s) {
  return html`<tr data-id="${s.id}">
    <td><div class="va-mono small fw-bold">${s.paymentReference}</div><div class="small text-muted">${s.voter?.fullName || ''}</div></td>
    <td class="d-none d-md-table-cell"><div>${s.contestantName} <span class="small text-muted">#${s.contestantNumber}</span></div><div class="small text-muted text-truncate" style="max-width:16rem">${s.competitionTitle}</div></td>
    <td class="text-end">${number(s.voteQuantity)}</td>
    <td class="text-end fw-bold">${naira(s.amountMinor)}</td>
    <td class="va-mono small d-none d-lg-table-cell">${s.bankTransactionReference || '—'}</td>
    <td class="small text-muted d-none d-sm-table-cell" title="Proof submitted ${formatDateTime(s.submittedAt)}">${relativeTime(s.submittedAt)}</td>
    <td class="text-end"><button class="btn btn-primary btn-sm" data-action="review" aria-label="Review payment ${s.paymentReference}"><i data-lucide="clipboard-check"></i><span class="d-none d-xl-inline">Review</span></button></td>
  </tr>`;
}

async function openById(id) {
  try {
    const snap = await getDoc(doc(db, 'voting_submissions', id));
    if (snap.exists()) review({ id: snap.id, ...snap.data() });
  } catch (err) { toast.error(err); }
}

function review(s) {
  if (!s) return;
  const actionable = ['PENDING', 'FLAGGED'].includes(s.status);
  const bank = s.bankAccountSnapshot || {};
  const check = (id, text) => raw(html`<div class="form-check mb-2"><input class="form-check-input" type="checkbox" id="${id}" data-check>
    <label class="form-check-label" for="${id}">${raw(text)}</label></div>`);
  const checklist = actionable ? html`
    <div class="va-section-title mt-4">Before you approve</div>
    <div class="border rounded p-3 bg-light-subtle">
      ${check('pv-c1', html`A transfer of <strong>${naira(s.amountMinor)}</strong> appears on the statement of <strong>${bank.bankName || 'the account'} ${bank.accountNumber || ''}</strong>.`)}
      ${check('pv-c2', html`Its bank transaction reference matches <strong class="va-mono">${s.bankTransactionReference || '—'}</strong>.`)}
      ${check('pv-c3', 'The sender and date are plausible for this vote (the system separately refuses any transfer already used).')}
      <label class="form-label small mt-2" for="pv-note">Note for the audit trail (optional)</label>
      <input class="form-control form-control-sm" id="pv-note" maxlength="500" placeholder="e.g. Statement line 14, 10:42">
    </div>` : '';
  const footer = actionable
    ? html`<button type="button" class="btn btn-soft-danger me-auto" data-act="reject"><i data-lucide="circle-x"></i>Reject</button>
      ${s.status === 'PENDING'
        ? raw('<button type="button" class="btn btn-soft" data-act="flag"><i data-lucide="flag"></i>Flag</button>')
        : raw('<button type="button" class="btn btn-soft" data-act="unflag"><i data-lucide="flag-off"></i>Return to queue</button>')}
      <button type="button" class="btn btn-primary" data-act="approve" disabled><i data-lucide="badge-check"></i>Approve &amp; credit ${number(s.voteQuantity)} votes</button>`
    : '<button class="btn btn-soft" data-bs-dismiss="modal">Close</button>';
  const body = html`<div class="row g-4">
    <div class="col-lg-7">${raw(submissionDetailHtml(s, { receipt: false }))}</div>
    <div class="col-lg-5"><div class="va-section-title mt-0">Receipt</div>${raw(receiptSlotHtml(s))}${raw(checklist)}</div>
  </div>`;
  const { el, close } = openModal({ title: `Review payment ${s.paymentReference}`, body, footer, size: 'modal-xl' });
  loadReceipt(el, s);
  if (!actionable) return;

  const approveBtn = el.querySelector('[data-act="approve"]');
  el.addEventListener('change', (e) => {
    if (e.target.matches('[data-check]')) approveBtn.disabled = !$$('[data-check]', el).every((c) => c.checked);
  });
  const after = (msg) => { toast.success(msg); close(); reset(); };
  const failed = (err) => {
    toast.error(err);
    // The submission changed under us (another verifier, or a conflict): refresh the queue.
    if (['failed-precondition', 'already-exists', 'not-found'].includes(err.code)) { close(); reset(); }
  };

  approveBtn.addEventListener('click', async () => {
    try {
      const r = await withBusy(approveBtn, () => callFn('paymentApprove', {
        submissionId: s.id, expectedAmountMinor: s.amountMinor, note: el.querySelector('#pv-note').value.trim() || undefined,
      }), 'Approving…');
      after(r.alreadyApproved ? 'This payment had already been approved; nothing changed.' : `Approved. ${number(r.votesCredited)} votes credited to ${s.contestantName}.`);
    } catch (err) { failed(err); }
  });
  el.querySelector('[data-act="reject"]').addEventListener('click', async () => {
    const { confirmed, reason } = await confirmDialog({
      title: `Reject ${s.paymentReference}?`, message: 'No votes will be credited. The voter sees this reason when they check their payment status.',
      confirmText: 'Reject payment', danger: true, requireReason: true, reasonLabel: 'Reason shown to the voter',
    });
    if (!confirmed) return;
    try { await callFn('paymentReject', { submissionId: s.id, reason }); after('Payment rejected.'); } catch (err) { failed(err); }
  });
  const flagBtn = el.querySelector('[data-act="flag"], [data-act="unflag"]');
  flagBtn.addEventListener('click', async () => {
    const flagged = flagBtn.dataset.act === 'flag';
    const { confirmed, reason } = await confirmDialog({
      title: flagged ? 'Flag for investigation?' : 'Return to the pending queue?',
      message: flagged ? 'Flagged payments stay out of the main queue until someone resolves them. The voter still sees “pending”.' : 'The payment goes back to the pending queue.',
      confirmText: flagged ? 'Flag payment' : 'Return to queue', requireReason: true, reasonLabel: 'Internal note',
    });
    if (!confirmed) return;
    try { await callFn('paymentFlag', { submissionId: s.id, flagged, reason }); after(flagged ? 'Payment flagged.' : 'Payment returned to the queue.'); } catch (err) { failed(err); }
  });
}
