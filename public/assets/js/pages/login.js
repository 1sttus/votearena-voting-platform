import { signInAdmin, completeTotpSignIn, requestPasswordReset, waitForUser } from '../core/auth.js';
import { friendlyError } from '../core/api.js';
import { withBusy, $ } from '../ui/dom.js';
import { renderIcons } from '../../vendor/icons.js';

renderIcons();

const params = new URLSearchParams(window.location.search);
const alertBox = $('#va-alert');
const REASONS = {
  'not-admin': ['warning', 'That account does not have administrator access.'],
  suspended: ['danger', 'Your administrator account is suspended. Contact a Super Administrator.'],
  'mfa-enrolled': ['success', 'Two-step verification is on. Sign in again with your authenticator code.'],
  'password-changed': ['success', 'Password updated. Please sign in again.'],
};

function showAlert(type, message) {
  alertBox.className = `alert alert-${type}`;
  alertBox.textContent = message;
}
function hideAlert() { alertBox.className = 'alert d-none'; }

if (REASONS[params.get('reason')]) showAlert(...REASONS[params.get('reason')]);

function safeNext() {
  const next = params.get('next') || '/admin/';
  // Only allow same-origin admin paths (prevents open redirects).
  return /^\/admin(\/[\w\-/?=&.%]*)?$/.test(next) ? next : '/admin/';
}

const steps = { password: $('#step-password'), mfa: $('#step-mfa'), reset: $('#step-reset') };
function go(step) {
  Object.entries(steps).forEach(([k, el]) => el.classList.toggle('d-none', k !== step));
  const first = steps[step].querySelector('input');
  if (first) first.focus();
}

let pendingMfa = null;

$('#toggle-password').addEventListener('click', (e) => {
  const input = $('#password');
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  e.currentTarget.setAttribute('aria-pressed', String(show));
  e.currentTarget.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  e.currentTarget.innerHTML = `<i data-lucide="${show ? 'eye-off' : 'eye'}"></i>`;
  renderIcons(e.currentTarget);
});

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  hideAlert();
  form.classList.add('was-validated');
  if (!form.checkValidity()) return;
  await withBusy($('#login-submit'), async () => {
    try {
      const res = await signInAdmin(form.email.value, form.password.value);
      if (res.status === 'mfa') {
        pendingMfa = res;
        $('#mfa-hint-name').textContent = res.hint.displayName ? ` (${res.hint.displayName})` : '';
        go('mfa');
        return;
      }
      window.location.replace(safeNext());
    } catch (err) {
      showAlert('danger', friendlyError(err));
      form.password.value = '';
      form.classList.remove('was-validated');
    }
  }, 'Signing in…');
});

$('#mfa-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  hideAlert();
  const code = form.code.value.replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) { form.code.classList.add('is-invalid'); return; }
  form.code.classList.remove('is-invalid');
  await withBusy($('#mfa-submit'), async () => {
    try {
      await completeTotpSignIn(pendingMfa.resolver, pendingMfa.hint, code);
      window.location.replace(safeNext());
    } catch (err) {
      showAlert('danger', friendlyError(err));
      form.code.value = '';
      form.code.focus();
    }
  }, 'Verifying…');
});

$('#mfa-back').addEventListener('click', () => { pendingMfa = null; hideAlert(); go('password'); });
$('#forgot-link').addEventListener('click', () => { hideAlert(); $('#reset-email').value = $('#email').value; go('reset'); });
$('#reset-back').addEventListener('click', () => { hideAlert(); go('password'); });

$('#reset-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  form.classList.add('was-validated');
  if (!form.checkValidity()) return;
  await withBusy($('#reset-submit'), async () => {
    try {
      await requestPasswordReset(form.email.value);
    } catch (err) {
      // Do not reveal whether the account exists; only surface transport/rate-limit errors.
      if (['auth/network-request-failed', 'auth/too-many-requests', 'auth/invalid-email'].includes(err.code)) {
        showAlert('danger', friendlyError(err));
        return;
      }
    }
    showAlert('success', 'If that email belongs to an account, a reset link is on its way.');
    go('password');
  }, 'Sending…');
});

// Already signed in (non-anonymous) and not bounced here with a reason? Skip the form.
waitForUser().then((u) => {
  if (u && !u.isAnonymous && !params.get('reason')) window.location.replace(safeNext());
});
