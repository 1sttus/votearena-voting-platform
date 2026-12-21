import { mountPublicLayout, setMeta } from './layout.js';
import { competitionById, contestantsOf } from './data.js';
import { ensureVoterSession, currentUid, savedSubmissions, saveSubmission, updateSaved, recentList } from './voter.js';
import { callFn } from '../core/api.js';
import { uploadFile } from '../core/upload.js';
import { html, raw, initials, withBusy, showFieldError, clearFieldErrors, formatDateTime, relativeTime } from '../ui/dom.js';
import { naira, number, competitionPhase, phaseBadge, PHASE_LABEL, compressImage, extensionFor, SUBMISSION_LABEL } from '../ui/format.js';
import { emptyState, errorState } from '../ui/states.js';
import { toast } from '../ui/toast.js';
import { renderIcons } from '../../vendor/icons.js';

mountPublicLayout({ active: 'competitions' });
setMeta('Vote');
const root = document.getElementById('vt-root');
const params = new URLSearchParams(location.search);
const ID = /^[A-Za-z0-9_-]{1,128}$/;

const stepper = (n) => html`<nav aria-label="Voting progress"><ol class="va-stepper">
  ${['Choose votes', 'Pay by transfer', 'Submit proof', 'Verification'].map((label, i) => raw(html`<li class="${i + 1 < n ? 'done' : i + 1 === n ? 'current' : ''}" ${i + 1 === n ? raw('aria-current="step"') : ''}>${i + 1}. ${label}</li>`))}
</ol></nav>`;

function fail(title, text) {
  root.innerHTML = emptyState(title, text, 'circle-x') + '<div class="text-center"><a class="btn btn-primary" href="/competitions?filter=OPEN">Find a competition</a></div>';
  renderIcons(root);
}

function copyButton(value, label) {
  return html`<button type="button" class="btn btn-soft btn-sm" data-copy="${value}" aria-label="Copy ${label}"><i data-lucide="copy"></i>Copy</button>`;
}
root.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  try { await navigator.clipboard.writeText(b.dataset.copy); toast.success('Copied.'); } catch { toast.warning(`Copy manually: ${b.dataset.copy}`); }
});

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------
async function main() {
  const sid = params.get('s');
  if (sid) {
    const rec = savedSubmissions().find((s) => s.submissionId === sid);
    if (!rec) return fail('Submission not found on this device', 'Use “Check vote status” with your payment reference and phone number.');
    return rec.status === 'AWAITING_PAYMENT' ? renderPayment(rec) : renderDone(rec);
  }
  const cid = params.get('competition');
  if (!cid) return renderRecent();
  if (!ID.test(cid)) return fail('Competition not found', 'The link may be incorrect.');
  try {
    const competition = await competitionById(cid);
    if (!competition) return fail('Competition not found', 'It may have been unpublished or the link is incorrect.');
    const contestants = await contestantsOf(cid);
    renderChoose(competition, contestants, params.get('contestant'));
  } catch (err) {
    console.error(err);
    root.innerHTML = errorState('We couldn’t load this competition. Check your connection and refresh.');
    renderIcons(root);
  }
}

function renderRecent() {
  const list = savedSubmissions();
  root.innerHTML = html`<div class="va-eyebrow">Your votes</div><h1 class="h2 mb-3">Vote</h1>
    <p class="text-muted">Choose a contestant from a competition to start voting.</p>
    <a class="btn btn-primary mb-4" href="/competitions?filter=OPEN"><i data-lucide="trophy"></i>Open competitions</a>
    ${list.length ? raw(html`<h2 class="h5 mt-3">Recent on this device</h2>${raw(recentList(list))}`) : ''}`;
  renderIcons(root);
}

// ---------------------------------------------------------------------------
// Step 1 — contestant, vote quantity, voter details
// ---------------------------------------------------------------------------
function renderChoose(c, contestants, preselect) {
  setMeta(`Vote · ${c.title}`);
  const phase = competitionPhase(c);
  const header = html`<div class="d-flex align-items-center gap-3 mb-4">
      ${c.logoUrl ? raw(html`<img class="va-thumb" src="${c.logoUrl}" alt="">`) : raw('<span class="va-thumb"><i data-lucide="trophy"></i></span>')}
      <div class="min-w-0"><div class="small text-muted">Voting in</div><a class="h5 mb-0 d-block text-reset text-decoration-none" href="/competition/${c.slug}">${c.title}</a></div>
      <div class="ms-auto">${raw(phaseBadge(c))}</div></div>`;
  if (phase !== 'OPEN') {
    root.innerHTML = header + emptyState(phase === 'UPCOMING' ? 'Voting has not opened yet' : 'Voting is closed',
      phase === 'UPCOMING' ? `Voting opens ${formatDateTime(c.startDate)}.` : `This competition is ${PHASE_LABEL[phase].toLowerCase()}.`, 'clock');
    renderIcons(root);
    return;
  }
  if (!contestants.length) { root.innerHTML = header + emptyState('No contestants yet', 'Please check back soon.', 'users'); renderIcons(root); return; }
  const min = c.minVoteQuantity || 1;
  const max = c.maxVoteQuantity || 100000;
  const chips = [...new Set([min, 5, 10, 25, 50, 100, 500].filter((n) => n >= min && n <= max))].slice(0, 6);
  const initial = contestants.find((k) => k.contestantId === preselect) ? preselect : '';

  root.innerHTML = html`${raw(stepper(1))}${raw(header)}
    <form id="vt-form" novalidate class="row g-4">
      <div class="col-lg-7">
        <div class="va-card"><div class="va-card-body">
          <h1 class="h4 mb-3">Choose your votes</h1>
          <label class="form-label" for="vt-contestant">Contestant</label>
          <select class="form-select mb-3" id="vt-contestant" name="contestantId" required>
            <option value="">Select a contestant…</option>
            ${contestants.map((k) => raw(html`<option value="${k.contestantId}" ${k.contestantId === initial ? raw('selected') : ''}>#${k.contestantNumber} — ${k.fullName}</option>`))}
          </select>
          <div class="invalid-feedback">Choose who you are voting for.</div>
          <div id="vt-picked" class="mb-3"></div>

          <label class="form-label" for="vt-qty">Number of votes</label>
          <div class="va-qty input-group mb-2">
            <button class="btn btn-soft" type="button" data-step="-1" aria-label="Fewer votes">−</button>
            <input class="form-control" type="number" id="vt-qty" name="voteQuantity" inputmode="numeric" min="${min}" max="${max}" step="1" required value="${Math.max(min, Math.min(10, max))}">
            <button class="btn btn-soft" type="button" data-step="1" aria-label="More votes">+</button>
          </div>
          <div class="d-flex flex-wrap gap-2 mb-1">${chips.map((n) => raw(html`<button type="button" class="btn btn-soft btn-sm" data-qty="${n}">${number(n)}</button>`))}</div>
          <div class="form-text">Between ${number(min)} and ${number(max)} votes per order · ${naira(c.pricePerVoteMinor)} per vote.</div>

          <div class="va-section-title">Your details</div>
          <div class="row g-3">
            <div class="col-12"><label class="form-label" for="vt-name">Full name</label>
              <input class="form-control" id="vt-name" name="fullName" required minlength="2" maxlength="100" autocomplete="name">
              <div class="invalid-feedback">Enter your name.</div></div>
            <div class="col-md-6"><label class="form-label" for="vt-phone">Phone number</label>
              <input class="form-control" id="vt-phone" name="phone" type="tel" required maxlength="20" placeholder="0803 123 4567" autocomplete="tel">
              <div class="invalid-feedback">Enter a valid Nigerian phone number.</div>
              <div class="form-text">Used with your reference to check your vote status. Never shown publicly.</div></div>
            <div class="col-md-6"><label class="form-label" for="vt-email">Email <span class="text-muted fw-normal">(optional)</span></label>
              <input class="form-control" id="vt-email" name="email" type="email" maxlength="254" autocomplete="email"></div>
          </div>
          <div class="va-hp" aria-hidden="true"><label for="vt-website">Website</label><input id="vt-website" name="website" tabindex="-1" autocomplete="off"></div>
          <div class="form-check mt-3">
            <input class="form-check-input" type="checkbox" id="vt-consent" name="consent" required>
            <label class="form-check-label small" for="vt-consent">I agree to the <a href="/terms" target="_blank">terms of voting</a> and <a href="/privacy" target="_blank">privacy policy</a>. I understand votes count only after my payment is verified.</label>
            <div class="invalid-feedback">Please accept the terms to continue.</div>
          </div>
        </div></div>
      </div>
      <div class="col-lg-5 align-self-start position-sticky" style="top:1rem">
        <div>
          <div class="va-total mb-3" aria-live="polite">
            <div class="small text-white-50">Amount to pay</div>
            <strong id="vt-total">${naira(0)}</strong>
            <div class="small text-white-50 mt-1" id="vt-breakdown"></div>
          </div>
          <button class="btn btn-gold btn-lg w-100" id="vt-submit" type="submit"><i data-lucide="arrow-right"></i>Get payment details</button>
          <p class="small text-muted mt-3 mb-0"><i data-lucide="shield-check"></i> The final amount is calculated and locked by VoteArena. You’ll receive a unique payment reference and the account to pay into.</p>
        </div>
      </div>
    </form>`;

  const form = root.querySelector('#vt-form');
  const qty = form.voteQuantity;
  const update = () => {
    const n = Math.floor(Number(qty.value));
    const valid = Number.isFinite(n) && n >= min && n <= max;
    root.querySelector('#vt-total').textContent = valid ? naira(n * c.pricePerVoteMinor) : '—';
    root.querySelector('#vt-breakdown').textContent = valid ? `${number(n)} vote${n === 1 ? '' : 's'} × ${naira(c.pricePerVoteMinor)}` : `Choose between ${number(min)} and ${number(max)} votes`;
  };
  const showPicked = () => {
    const k = contestants.find((x) => x.contestantId === form.contestantId.value);
    root.querySelector('#vt-picked').innerHTML = k ? html`<div class="d-flex align-items-center gap-3 p-2 rounded border bg-light">
      ${k.photoUrl ? raw(html`<img class="va-thumb" src="${k.photoUrl}" alt="">`) : raw(html`<span class="va-thumb">${initials(k.fullName)}</span>`)}
      <div><div class="fw-bold">${k.fullName}</div><div class="small text-muted">Contestant #${k.contestantNumber}${k.category ? ` · ${k.category}` : ''}</div></div></div>` : '';
  };
  qty.addEventListener('input', update);
  form.addEventListener('click', (e) => {
    const s = e.target.closest('[data-step]');
    const q = e.target.closest('[data-qty]');
    if (s) qty.value = Math.min(max, Math.max(min, (Math.floor(Number(qty.value)) || min) + Number(s.dataset.step)));
    if (q) qty.value = q.dataset.qty;
    if (s || q) update();
  });
  form.contestantId.addEventListener('change', showPicked);
  update();
  showPicked();
  renderIcons(root);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearFieldErrors(form);
    form.classList.add('was-validated');
    const phone = form.phone.value.replace(/[\s()-]/g, '');
    form.phone.setCustomValidity(/^(\+?234|0)[789][01]\d{8}$/.test(phone) ? '' : 'invalid');
    if (!form.checkValidity()) { form.querySelector(':invalid')?.focus(); return; }
    const k = contestants.find((x) => x.contestantId === form.contestantId.value);
    await withBusy(root.querySelector('#vt-submit'), async () => {
      try {
        const uid = await ensureVoterSession();
        const res = await callFn('votingCreateSubmission', {
          competitionId: c.id,
          contestantId: k.contestantId,
          voteQuantity: Math.floor(Number(qty.value)),
          consent: form.consent.checked,
          website: form.website.value,
          voter: { fullName: form.fullName.value.trim(), phone, email: form.email.value.trim() || undefined },
        });
        const rec = { ...res, status: 'AWAITING_PAYMENT', uid, competitionSlug: c.slug, createdAt: new Date().toISOString() };
        saveSubmission(rec);
        history.pushState(null, '', `/vote?s=${encodeURIComponent(res.submissionId)}`);
        renderPayment(rec);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } catch (err) {
        const field = err.details && err.details.field;
        const map = { 'voter.fullName': 'fullName', 'voter.phone': 'phone', 'voter.email': 'email' };
        if (field && showFieldError(form, map[field] || field, err.message)) return;
        toast.error(err);
      }
    }, 'Creating your reference…');
  });
}

// ---------------------------------------------------------------------------
// Step 2/3 — payment instructions and proof
// ---------------------------------------------------------------------------
function renderPayment(rec) {
  setMeta(`Pay · ${rec.paymentReference}`);
  const bank = rec.bankAccount || {};
  const due = rec.paymentDueBy ? new Date(rec.paymentDueBy) : null;
  const overdue = due && due.getTime() < Date.now();
  root.innerHTML = html`${raw(stepper(2))}
    <div class="row g-4">
      <div class="col-lg-6">
        <div class="va-card h-100"><div class="va-card-body">
          <h1 class="h4">Transfer ${naira(rec.amountMinor)}</h1>
          <p class="text-muted small">For <strong>${number(rec.voteQuantity)} votes</strong> for <strong>${rec.contestantName}</strong> (#${rec.contestantNumber}) in ${rec.competitionTitle}.</p>
          <div class="mb-3"><div class="small text-muted">Your payment reference</div>
            <div class="d-flex align-items-center gap-2 flex-wrap"><span class="va-ref va-mono" id="vt-ref">${rec.paymentReference}</span>${raw(copyButton(rec.paymentReference, 'payment reference'))}</div>
            <div class="form-text">Keep this reference. Add it to your transfer narration if your bank allows.</div></div>
          <div class="va-bank mb-3">
            <div class="small text-muted">Bank</div><div class="fw-bold mb-2">${bank.bankName || '—'}</div>
            <div class="small text-muted">Account number</div>
            <div class="d-flex align-items-center gap-2 mb-2"><span class="acct va-mono">${bank.accountNumber || '—'}</span>${bank.accountNumber ? raw(copyButton(bank.accountNumber, 'account number')) : ''}</div>
            <div class="small text-muted">Account name</div><div class="fw-bold">${bank.accountName || '—'}</div>
          </div>
          <div class="d-flex justify-content-between align-items-center p-3 rounded bg-light mb-2"><span class="fw-semibold">Exact amount</span>
            <span class="d-flex align-items-center gap-2"><strong class="fs-5">${naira(rec.amountMinor)}</strong>${raw(copyButton(String(rec.amountMinor / 100), 'amount'))}</span></div>
          ${due ? raw(html`<p class="small ${overdue ? 'text-danger fw-bold' : 'text-muted'} mb-0"><i data-lucide="timer"></i> ${overdue ? 'The payment deadline has passed' : `Pay and submit proof by ${formatDateTime(due)}`}.</p>`) : ''}
        </div></div>
      </div>
      <div class="col-lg-6">
        <div class="va-card h-100"><div class="va-card-body">
          <h2 class="h4">After you pay</h2>
          <p class="text-muted small">Enter the transaction reference (session ID) from your bank receipt so we can match your transfer.</p>
          <form id="vt-pay" novalidate>
            <div class="mb-3"><label class="form-label" for="vt-txref">Bank transaction reference</label>
              <input class="form-control va-mono" id="vt-txref" name="bankTransactionReference" required minlength="4" maxlength="80" autocomplete="off">
              <div class="invalid-feedback">Enter the transaction reference from your receipt.</div></div>
            <div class="mb-3"><label class="form-label" for="vt-payer">Name on the paying account <span class="text-muted fw-normal">(optional)</span></label>
              <input class="form-control" id="vt-payer" name="payerName" maxlength="100"></div>
            ${rec.uid && rec.uid !== currentUid() ? raw(html`<div class="mb-3"><label class="form-label" for="vt-phone2">Phone number used when voting</label>
              <input class="form-control" id="vt-phone2" name="phone" type="tel" required maxlength="20"><div class="form-text">Needed because you started this vote in another session.</div></div>`) : ''}
            <div class="mb-3"><label class="form-label" for="vt-receipt">Receipt <span class="text-muted fw-normal">(recommended)</span></label>
              <input class="form-control" id="vt-receipt" name="receipt" type="file" accept="image/jpeg,image/png,image/webp,application/pdf">
              <div class="form-text">Screenshot or PDF, up to 5 MB. Speeds up verification.</div>
              <div class="progress mt-2" id="vt-progress" hidden role="progressbar" aria-label="Receipt upload progress" style="height:.35rem"><div class="progress-bar bg-success" style="width:0%"></div></div></div>
            <button class="btn btn-primary btn-lg w-100" id="vt-pay-submit" type="submit"><i data-lucide="send"></i>I have paid — submit proof</button>
          </form>
          <p class="small text-muted mt-3 mb-0">Not ready yet? You can return to this page later on this device, from <a href="/vote">Vote → Recent</a>.</p>
        </div></div>
      </div>
    </div>`;
  renderIcons(root);

  const form = root.querySelector('#vt-pay');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearFieldErrors(form);
    form.classList.add('was-validated');
    if (!form.checkValidity()) return;
    await withBusy(root.querySelector('#vt-pay-submit'), async () => {
      try {
        const uid = await ensureVoterSession();
        let receiptPath;
        const file = form.receipt.files[0];
        if (file && uid === rec.uid) {
          let blob = file;
          if (file.type === 'application/pdf') {
            if (file.size > 5 * 1024 * 1024) throw Object.assign(new Error('The PDF is larger than 5 MB.'), { field: 'receipt' });
          } else blob = await compressImage(file, { maxSize: 2000, quality: 0.88 });
          const bar = root.querySelector('#vt-progress');
          bar.hidden = false;
          receiptPath = await uploadFile(`receipts/${rec.competitionId}/${rec.submissionId}/receipt-${Date.now()}.${extensionFor(blob.type)}`, blob, {
            onProgress: (p) => { bar.firstElementChild.style.width = `${Math.round(p * 100)}%`; },
          });
        } else if (file) {
          toast.warning('Receipts can only be uploaded from the device that started this vote. Your reference was still submitted.');
        }
        const res = await callFn('votingSubmitPayment', {
          submissionId: rec.submissionId,
          bankTransactionReference: form.bankTransactionReference.value.trim(),
          payerName: form.payerName.value.trim() || undefined,
          receiptPath,
          phone: form.phone ? form.phone.value.trim() : undefined,
        });
        updateSaved(rec.submissionId, { status: res.status || 'PENDING', submittedAt: new Date().toISOString() });
        renderDone({ ...rec, status: res.status || 'PENDING' });
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } catch (err) {
        const field = err.field || (err.details && err.details.field);
        if (field && showFieldError(form, field, err.message)) return;
        if (err.code === 'already-exists') { showFieldError(form, 'bankTransactionReference', err.message); return; }
        if (err.code === 'failed-precondition' && /already been submitted/i.test(err.message)) {
          updateSaved(rec.submissionId, { status: 'PENDING' });
          renderDone({ ...rec, status: 'PENDING' });
          return;
        }
        toast.error(err);
      }
    }, 'Submitting…');
  });
}

function renderDone(rec) {
  setMeta('Payment submitted');
  const pending = ['PENDING', 'FLAGGED'].includes(rec.status);
  root.innerHTML = html`${raw(stepper(4))}
    <div class="va-card"><div class="va-card-body text-center py-5">
      <div class="va-state-icon mx-auto mb-3" style="width:4rem;height:4rem;border-radius:50%;display:grid;place-items:center;background:var(--va-emerald-100);color:var(--va-emerald-700)"><i data-lucide="${pending ? 'hourglass' : 'circle-check'}"></i></div>
      <h1 class="h3">${pending ? 'Payment proof received' : SUBMISSION_LABEL[rec.status] || 'Submitted'}</h1>
      <p class="text-muted mx-auto" style="max-width:32rem">${pending
        ? `Thank you! An administrator will verify your transfer. Your ${number(rec.voteQuantity)} votes for ${rec.contestantName} will be credited once it is approved.`
        : 'Check the latest status of this vote below.'}</p>
      <div class="mb-4"><div class="small text-muted">Payment reference</div><div class="va-ref va-mono">${rec.paymentReference}</div></div>
      <div class="d-flex flex-wrap justify-content-center gap-2">
        <a class="btn btn-primary" href="/status?ref=${encodeURIComponent(rec.paymentReference)}"><i data-lucide="search"></i>Check status</a>
        ${rec.competitionSlug ? raw(html`<a class="btn btn-soft" href="/competition/${rec.competitionSlug}"><i data-lucide="vote"></i>Vote again</a>`) : ''}
      </div>
    </div></div>`;
  renderIcons(root);
}

window.addEventListener('popstate', () => location.reload());
main();
