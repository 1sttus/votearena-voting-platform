/**
 * Shared rendering of a voting submission for the admin Submissions page and the Payment Verification
 * Centre: details, receipt preview and the reversal dialog.
 */
import { storage } from '../core/firebase.js';
import { callFn } from '../core/api.js';
import { html, raw, formatDateTime, withBusy } from '../ui/dom.js';
import { naira, number, submissionBadge } from '../ui/format.js';
import { toast } from '../ui/toast.js';
import { openModal } from '../ui/modal.js';
import { renderIcons } from '../../vendor/icons.js';
import { storageRef, getDownloadURL } from '../../vendor/firebase.js';

const kv = (k, v) => raw(html`<dt>${k}</dt><dd>${v ?? '—'}</dd>`);

export function receiptSlotHtml(s) {
  return html`<div data-receipt>${s.receiptPath ? raw('<span class="small text-muted">Loading receipt…</span>') : raw('<span class="small text-muted">No receipt uploaded.</span>')}</div>`;
}

export function submissionDetailHtml(s, { receipt = true } = {}) {
  const bank = s.bankAccountSnapshot || {};
  return html`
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
      ${kv('Bank transaction ref.', s.bankTransactionReference || 'Not yet submitted')}${kv('Payer name', s.payerName || '—')}${kv('Proof submitted', formatDateTime(s.submittedAt))}</dl>
    ${s.status === 'FLAGGED' || s.flagReason ? raw(html`<div class="va-section-title">Review</div><dl class="va-kv">${kv('Flag reason', s.flagReason)}</dl>`) : ''}
    ${s.reviewedAt ? raw(html`<div class="va-section-title">Decision</div><dl class="va-kv">${kv('Decided', formatDateTime(s.reviewedAt))}
      ${s.reviewNote ? kv('Verifier note', s.reviewNote) : ''}${s.rejectionReason ? kv('Rejection reason', s.rejectionReason) : ''}
      ${s.reversedAt ? kv('Reversed', formatDateTime(s.reversedAt)) : ''}${s.reversalReason ? kv('Reversal reason', s.reversalReason) : ''}</dl>`) : ''}
    ${receipt ? raw(`<div class="mt-3">${receiptSlotHtml(s)}</div>`) : ''}`;
}

/** Fill the [data-receipt] slot inside `root` with the receipt image or PDF link. */
export function loadReceipt(root, s) {
  const slot = root.querySelector('[data-receipt]');
  if (!slot || !s.receiptPath) return;
  getDownloadURL(storageRef(storage, s.receiptPath)).then((url) => {
    slot.innerHTML = /\.pdf$/i.test(s.receiptPath)
      ? html`<a class="btn btn-soft" href="${url}" target="_blank" rel="noopener"><i data-lucide="file-text"></i>Open PDF receipt</a>`
      : html`<a href="${url}" target="_blank" rel="noopener" title="Open full size"><img src="${url}" alt="Payment receipt for ${s.paymentReference}" class="img-fluid rounded border" style="max-height:22rem"></a>`;
    renderIcons(slot);
  }).catch(() => { slot.textContent = 'Receipt could not be loaded.'; });
}

/**
 * Reverse an approved payment: requires a reason and typing the confirmation phrase. Resolves true when
 * the reversal was applied (or had already been applied).
 */
export function reverseDialog(s) {
  return new Promise((resolve) => {
    let done = false;
    const phrase = `REVERSE ${s.paymentReference}`;
    const body = html`
      <div class="alert alert-danger small d-flex gap-2"><i data-lucide="triangle-alert"></i><div>This removes <strong>${number(s.voteQuantity)} votes</strong> from
        #${s.contestantNumber} ${s.contestantName} and marks the transaction as reversed. The original approval stays in the ledger; a new negative entry is added. The bank reference can never be used again.</div></div>
      <form novalidate>
        <div class="mb-3"><label class="form-label" for="rv-reason">Reason</label>
          <textarea class="form-control" id="rv-reason" name="reason" rows="3" maxlength="500" required placeholder="e.g. Bank recalled the transfer on 12 March (chargeback ref …)"></textarea>
          <div class="invalid-feedback">Give a reason of at least 10 characters.</div></div>
        <div><label class="form-label" for="rv-confirm">Type <span class="va-mono fw-bold">${phrase}</span> to confirm</label>
          <input class="form-control va-mono" id="rv-confirm" name="confirmation" autocomplete="off" spellcheck="false" required>
          <div class="invalid-feedback">Type the phrase exactly.</div></div>
      </form>`;
    const footer = '<button type="button" class="btn btn-soft" data-bs-dismiss="modal">Cancel</button><button type="button" class="btn btn-danger" data-go><i data-lucide="undo-2"></i>Reverse payment</button>';
    const { el, close } = openModal({ title: `Reverse ${s.paymentReference}?`, body, footer });
    const go = el.querySelector('[data-go]');
    go.addEventListener('click', async () => {
      const reason = el.querySelector('#rv-reason');
      const confirmation = el.querySelector('#rv-confirm');
      reason.classList.toggle('is-invalid', reason.value.trim().length < 10);
      confirmation.classList.toggle('is-invalid', confirmation.value.trim().toUpperCase() !== phrase);
      if (el.querySelector('.is-invalid')) { el.querySelector('.is-invalid').focus(); return; }
      try {
        const r = await withBusy(go, () => callFn('paymentReverse', { submissionId: s.id, reason: reason.value.trim(), confirmation: confirmation.value.trim() }), 'Reversing…');
        toast.success(r.alreadyReversed ? 'This payment had already been reversed.' : `Reversed. ${number(r.votesRemoved)} votes removed.`);
        done = true;
        resolve(true);
        close();
      } catch (err) { toast.error(err); }
    });
    el.addEventListener('hidden.bs.modal', () => { if (!done) resolve(false); });
  });
}
