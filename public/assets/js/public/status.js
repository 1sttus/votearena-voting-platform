import { mountPublicLayout } from './layout.js';
import { ensureVoterSession, savedSubmissions, updateSaved, recentList } from './voter.js';
import { callFn } from '../core/api.js';
import { html, raw, withBusy, clearFieldErrors, showFieldError, formatDateTime } from '../ui/dom.js';
import { naira, number } from '../ui/format.js';
import { renderIcons } from '../../vendor/icons.js';

mountPublicLayout({ active: 'status' });
const form = document.getElementById('st-form');
const result = document.getElementById('st-result');
const ref = new URLSearchParams(location.search).get('ref');
if (ref) form.reference.value = ref.slice(0, 20);

const STATUS = {
  AWAITING_PAYMENT: { label: 'Awaiting your payment', icon: 'wallet', tone: 'va-badge-muted', text: 'We have not received your payment proof yet. Transfer the amount below, then submit your transaction reference on the vote page.' },
  PENDING: { label: 'Pending verification', icon: 'hourglass', tone: 'va-badge-gold', text: 'Your payment proof was received and is waiting to be verified. Votes are credited after approval.' },
  APPROVED: { label: 'Approved — votes credited', icon: 'badge-check', tone: 'va-badge-emerald', text: 'Your payment was verified and your votes have been added to the contestant’s total. Thank you for voting!' },
  REJECTED: { label: 'Rejected', icon: 'circle-x', tone: 'va-badge-danger', text: 'Your payment could not be verified. See the reason below, or contact support with your reference.' },
  EXPIRED: { label: 'Expired', icon: 'clock', tone: 'va-badge-muted', text: 'No payment proof was submitted before the deadline. Start a new vote if voting is still open.' },
  CANCELLED: { label: 'Cancelled', icon: 'circle-slash', tone: 'va-badge-muted', text: 'This submission was cancelled.' },
  REVERSED: { label: 'Reversed', icon: 'undo-2', tone: 'va-badge-danger', text: 'This payment was approved but later reversed (for example, the bank recalled the transfer), so its votes were removed. Contact support with your reference if you think this is a mistake.' },
};

function showResult(r) {
  const s = STATUS[r.status] || { label: r.status, icon: 'info', tone: 'va-badge-muted', text: '' };
  const kv = (k, v) => raw(html`<dt>${k}</dt><dd>${v}</dd>`);
  result.innerHTML = html`<div class="va-card"><div class="va-card-body">
    <div class="d-flex justify-content-between align-items-start gap-2 flex-wrap mb-3">
      <div><div class="small text-muted">Payment reference</div><div class="va-ref va-mono">${r.paymentReference}</div></div>
      <span class="va-badge ${s.tone}"><i data-lucide="${s.icon}"></i>${s.label}</span></div>
    <p>${s.text}</p>
    ${r.rejectionReason ? raw(html`<div class="alert alert-danger small"><strong>Reason:</strong> ${r.rejectionReason}</div>`) : ''}
    <dl class="va-kv">${kv('Competition', r.competitionTitle)}${kv('Contestant', `#${r.contestantNumber} ${r.contestantName}`)}${kv('Votes', number(r.voteQuantity))}${kv('Amount', naira(r.amountMinor))}
      ${kv('Created', formatDateTime(r.createdAt))}${r.submittedAt ? kv('Proof submitted', formatDateTime(r.submittedAt)) : ''}${r.reviewedAt ? kv('Reviewed', formatDateTime(r.reviewedAt)) : ''}</dl>
    ${r.bankAccount ? raw(html`<div class="va-bank mt-3"><div class="small text-muted">Pay into</div><div class="fw-bold">${r.bankAccount.bankName}</div>
      <div class="acct va-mono">${r.bankAccount.accountNumber}</div><div>${r.bankAccount.accountName}</div>
      ${r.paymentDueBy ? raw(html`<div class="small text-muted mt-2">Submit proof by ${formatDateTime(r.paymentDueBy)}</div>`) : ''}</div>
      ${savedSubmissions().some((x) => x.submissionId === r.submissionId) ? raw(html`<a class="btn btn-primary mt-3" href="/vote?s=${r.submissionId}"><i data-lucide="send"></i>Submit payment proof</a>`) : ''}`) : ''}
  </div></div>`;
  renderIcons(result);
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearFieldErrors(form);
  form.classList.add('was-validated');
  if (!form.checkValidity()) return;
  await withBusy(document.getElementById('st-submit'), async () => {
    try {
      await ensureVoterSession();
      const r = await callFn('votingLookupStatus', { reference: form.reference.value.trim(), phone: form.phone.value.trim() });
      updateSaved(r.submissionId, { status: r.status });
      showResult(r);
    } catch (err) {
      result.innerHTML = '';
      if (err.code === 'not-found') { showFieldError(form, 'reference', 'No vote matches that reference and phone number.'); return; }
      if (err.details && err.details.field && showFieldError(form, err.details.field, err.message)) return;
      result.innerHTML = html`<div class="alert alert-danger">${err.message}</div>`;
    }
  }, 'Checking…');
});

const recent = savedSubmissions();
if (recent.length) {
  document.getElementById('st-recent').innerHTML = html`<h2 class="h6 text-muted">Recent votes on this device</h2>${raw(recentList(recent))}`;
}
renderIcons(document);
