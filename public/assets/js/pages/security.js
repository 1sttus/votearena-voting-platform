import { requireAdmin, reauthenticate, logout } from '../core/auth.js';
import { auth, usingEmulators } from '../core/firebase.js';
import { friendlyError } from '../core/api.js';
import { mountShell, bootError } from '../admin/shell.js';
import { html, $, withBusy, formatDateTime } from '../ui/dom.js';
import { toast } from '../ui/toast.js';
import { openModal, confirmDialog } from '../ui/modal.js';
import { renderIcons } from '../../vendor/icons.js';
import { toDataURL } from '../../vendor/qrcode.js';
import { multiFactor, TotpMultiFactorGenerator, updatePassword } from '../../vendor/firebase.js';

let session;
try {
  session = await requireAdmin({ allowMfaPending: true });
  mountShell({ active: 'security', title: 'Account Security', session });
  init();
} catch (err) {
  bootError(err);
}

function init() {
  const params = new URLSearchParams(window.location.search);
  $('#sec-required').hidden = !(session.admin.mfaRequired && !session.mfaSatisfied) && params.get('enroll') !== 'required';
  $('#sec-emulator').hidden = !usingEmulators;
  $('#pw-username').value = session.admin.email;
  renderFactors();
  $('#sec-enroll').addEventListener('click', startEnrolment);
  $('#pw-form').addEventListener('submit', changePassword);
}

/** Ask for a TOTP code (used when re-authenticating an account that already has MFA). */
function promptCode(title = 'Enter your authenticator code') {
  return new Promise((resolve) => {
    let done = false;
    const { el, close } = openModal({
      title,
      body: `<label class="form-label" for="reauth-code">6-digit code</label>
        <input class="form-control va-otp-input" id="reauth-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="\\d{6}">
        <div class="invalid-feedback">Enter the 6-digit code.</div>`,
      footer: '<button class="btn btn-soft" data-bs-dismiss="modal">Cancel</button><button class="btn btn-primary" id="reauth-ok">Verify</button>',
    });
    const input = el.querySelector('#reauth-code');
    el.addEventListener('shown.bs.modal', () => input.focus());
    const submit = () => {
      if (!/^\d{6}$/.test(input.value.trim())) { input.classList.add('is-invalid'); return; }
      done = true;
      resolve(input.value.trim());
      close();
    };
    el.querySelector('#reauth-ok').addEventListener('click', submit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    el.addEventListener('hidden.bs.modal', () => { if (!done) resolve(null); });
  });
}

/** Ask for the current password, then re-authenticate (with TOTP if enrolled). */
function confirmPassword(purpose) {
  return new Promise((resolve) => {
    let done = false;
    const { el, close } = openModal({
      title: 'Confirm it’s you',
      body: html`<p class="text-muted">${purpose}</p>
        <form id="reauth-form" novalidate><input type="text" autocomplete="username" value="${session.admin.email}" hidden>
        <label class="form-label" for="reauth-pw">Current password</label>
        <input class="form-control" type="password" id="reauth-pw" autocomplete="current-password" required>
        <div class="invalid-feedback" id="reauth-err">Enter your password.</div></form>`,
      footer: '<button class="btn btn-soft" data-bs-dismiss="modal">Cancel</button><button class="btn btn-primary" id="reauth-go" type="submit" form="reauth-form">Continue</button>',
    });
    const input = el.querySelector('#reauth-pw');
    el.addEventListener('shown.bs.modal', () => input.focus());
    el.querySelector('#reauth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!input.value) { input.classList.add('is-invalid'); return; }
      await withBusy(el.querySelector('#reauth-go'), async () => {
        try {
          await reauthenticate(input.value, () => promptCode());
          done = true;
          resolve(true);
          close();
        } catch (err) {
          input.classList.add('is-invalid');
          el.querySelector('#reauth-err').textContent = friendlyError(err);
        }
      }, 'Checking…');
    });
    el.addEventListener('hidden.bs.modal', () => { if (!done) resolve(false); });
  });
}

function renderFactors() {
  const factors = multiFactor(auth.currentUser).enrolledFactors;
  const list = $('#sec-factors');
  $('#sec-mfa-badge').innerHTML = factors.length
    ? '<span class="va-badge va-badge-emerald va-badge-dot">On</span>'
    : `<span class="va-badge ${session.admin.mfaRequired ? 'va-badge-danger' : 'va-badge-muted'} va-badge-dot">Off</span>`;
  list.innerHTML = factors.length
    ? factors.map((f) => html`<li class="list-group-item d-flex align-items-center gap-3" data-uid="${f.uid}">
        <i data-lucide="smartphone"></i><div class="flex-grow-1"><div class="fw-bold">${f.displayName || 'Authenticator app'}</div>
        <div class="small text-muted">Added ${formatDateTime(f.enrollmentTime)}</div></div>
        <button class="btn btn-soft-danger btn-sm" data-remove="${f.uid}"><i data-lucide="trash-2"></i>Remove</button></li>`).join('')
    : '<li class="list-group-item text-muted small">No second factor enrolled yet.</li>';
  $('#sec-enroll').hidden = factors.some((f) => f.factorId === TotpMultiFactorGenerator.FACTOR_ID);
  list.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => removeFactor(b.dataset.remove, factors.length)));
  renderIcons($('#va-page'));
}

async function startEnrolment() {
  if (!(await confirmPassword('Re-enter your password to set up two-step verification.'))) return;
  let secret;
  try {
    const mfaSession = await multiFactor(auth.currentUser).getSession();
    secret = await TotpMultiFactorGenerator.generateSecret(mfaSession);
  } catch (err) {
    toast.error(err.code === 'auth/operation-not-allowed' || err.code === 'auth/admin-restricted-operation'
      ? 'TOTP multi-factor authentication is not enabled for this Firebase project (Identity Platform required).'
      : friendlyError(err));
    return;
  }
  // The QR code is rendered locally — the secret is never sent to any third-party service.
  const otpauth = secret.generateQrCodeUrl(session.admin.email, 'VoteArena');
  const qr = await toDataURL(otpauth, { width: 220, margin: 1, color: { dark: '#0b1630', light: '#ffffff' } });
  const { el, close } = openModal({
    title: 'Set up your authenticator app',
    size: 'modal-lg',
    staticBackdrop: true,
    body: html`<div class="row g-4 align-items-center">
      <div class="col-md-5 text-center"><img src="${qr}" alt="QR code for your authenticator app" width="220" height="220" class="border rounded p-2 bg-white">
        <div class="small text-muted mt-2">Can’t scan? Enter this key:</div>
        <code class="d-block user-select-all small mt-1" style="word-break:break-all">${secret.secretKey}</code></div>
      <div class="col-md-7"><ol class="ps-3 mb-4"><li>Open your authenticator app and add a new account.</li><li>Scan the QR code (or type the key).</li><li>Enter the 6-digit code it shows.</li></ol>
        <form id="enroll-form" novalidate><label class="form-label" for="enroll-code">Verification code</label>
        <input class="form-control va-otp-input" id="enroll-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required>
        <div class="invalid-feedback" id="enroll-err">Enter the 6-digit code.</div>
        <label class="form-label mt-3" for="enroll-name">Device name <span class="text-muted fw-normal">(optional)</span></label>
        <input class="form-control" id="enroll-name" maxlength="40" placeholder="e.g. My phone"></form></div></div>`,
    footer: '<button class="btn btn-soft" data-bs-dismiss="modal">Cancel</button><button class="btn btn-primary" id="enroll-go" type="submit" form="enroll-form"><i data-lucide="shield-check"></i>Verify and enable</button>',
  });
  el.querySelector('#enroll-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = el.querySelector('#enroll-code');
    const code = input.value.trim();
    if (!/^\d{6}$/.test(code)) { input.classList.add('is-invalid'); return; }
    await withBusy(el.querySelector('#enroll-go'), async () => {
      try {
        const assertion = TotpMultiFactorGenerator.assertionForEnrollment(secret, code);
        await multiFactor(auth.currentUser).enroll(assertion, el.querySelector('#enroll-name').value.trim() || 'Authenticator app');
        close();
        toast.success('Two-step verification is on. Please sign in again.');
        // A fresh sign-in issues a token that carries the second factor, which the backend and rules require.
        setTimeout(() => logout('mfa-enrolled'), 1200);
      } catch (err) {
        input.classList.add('is-invalid');
        el.querySelector('#enroll-err').textContent = friendlyError(err);
      }
    }, 'Verifying…');
  });
}

async function removeFactor(uid, count) {
  if (session.admin.mfaRequired && count <= 1) {
    toast.warning('Your role requires two-step verification. Add another factor before removing this one.');
    return;
  }
  const { confirmed } = await confirmDialog({
    title: 'Remove this authenticator?', message: 'You will no longer be asked for a code from this device when signing in.',
    confirmText: 'Remove', danger: true,
  });
  if (!confirmed) return;
  if (!(await confirmPassword('Re-enter your password to remove a second factor.'))) return;
  try {
    await multiFactor(auth.currentUser).unenroll(uid);
    toast.success('Authenticator removed.');
    renderFactors();
  } catch (err) { toast.error(friendlyError(err)); }
}

async function changePassword(e) {
  e.preventDefault();
  const form = e.currentTarget;
  form.confirm.setCustomValidity(form.confirm.value !== form.next.value ? 'mismatch' : '');
  form.classList.add('was-validated');
  if (!form.checkValidity()) return;
  if (form.next.value === form.current.value) { toast.warning('Choose a password different from your current one.'); return; }
  await withBusy($('#pw-submit'), async () => {
    try {
      await reauthenticate(form.current.value, () => promptCode());
      await updatePassword(auth.currentUser, form.next.value);
      toast.success('Password updated. Please sign in again.');
      setTimeout(() => logout('password-changed'), 1200);
    } catch (err) {
      toast.error(friendlyError(err));
    }
  }, 'Updating…');
}
