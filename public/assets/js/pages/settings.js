import { requireAdmin } from '../core/auth.js';
import { db } from '../core/firebase.js';
import { callFn } from '../core/api.js';
import { mountShell, bootError } from '../admin/shell.js';
import { html, raw, $, $$, withBusy, showFieldError, clearFieldErrors } from '../ui/dom.js';
import { emptyState, errorState } from '../ui/states.js';
import { toast } from '../ui/toast.js';
import { confirmDialog } from '../ui/modal.js';
import { renderIcons } from '../../vendor/icons.js';
import { doc, getDoc, getDocs, collection, query, where } from '../../vendor/firebase.js';

let session;
let loaded = { public: {}, global: {} };

try {
  session = await requireAdmin();
  mountShell({ active: 'settings', title: 'Platform Settings', session });
  if (!session.can('settings.manage')) {
    $('#va-page').innerHTML = emptyState('Not available', 'Only Super Administrators can change platform settings.', 'lock');
    renderIcons($('#va-page'));
  } else {
    await load();
    $('#set-form').addEventListener('submit', save);
    $('#set-reset').addEventListener('click', () => { fill(); toast.success('Changes discarded.'); });
  }
} catch (err) {
  bootError(err);
}

async function load() {
  const form = $('#set-form');
  form.querySelectorAll('input,button,select').forEach((i) => { i.disabled = true; });
  try {
    const banks = await getDocs(query(collection(db, 'bank_accounts'), where('scope', '==', 'PLATFORM'), where('status', '==', 'ACTIVE')));
    const sel = $('#s-platform-bank');
    banks.docs.forEach((d) => sel.add(new Option(`${d.get('bankName')} · ${d.get('accountNumber')} (${d.get('label') || d.get('accountName')})`, d.id)));
    const [p, g] = await Promise.all([getDoc(doc(db, 'platform_settings', 'public')), getDoc(doc(db, 'platform_settings', 'global'))]);
    loaded = { public: p.exists() ? p.data() : {}, global: g.exists() ? g.data() : {} };
    fill();
  } catch (err) {
    $('#va-page').innerHTML = errorState(err.message, 'set-retry');
    renderIcons($('#va-page'));
    $('#set-retry').addEventListener('click', () => window.location.reload());
    return;
  }
  form.querySelectorAll('input,button,select').forEach((i) => { i.disabled = false; });
}

function fill() {
  const f = $('#set-form');
  const pub = loaded.public;
  f.platformName.value = pub.platformName || 'VoteArena';
  f.tagline.value = pub.tagline || '';
  f.supportEmail.value = pub.supportEmail || '';
  f.supportPhone.value = pub.supportPhone || '';
  const mode = loaded.global.bankAccountMode || 'PLATFORM';
  $$('input[name="bankAccountMode"]', f).forEach((r) => { r.checked = r.value === mode; });
  const sel = $('#s-platform-bank');
  const current = loaded.global.platformBankAccountId || '';
  if (current && ![...sel.options].some((o) => o.value === current)) sel.add(new Option('(inactive account)', current));
  sel.value = current;
  const required = (loaded.global.security && loaded.global.security.mfaRequiredRoles) || [];
  $('#s-mfa-roles').innerHTML = Object.entries(session.roleLabels).map(([k, label]) => html`
    <div class="form-check"><input class="form-check-input" type="checkbox" name="mfaRequiredRoles" value="${k}" id="mfa-${k}" ${required.includes(k) ? raw('checked') : ''}>
    <label class="form-check-label" for="mfa-${k}">${label}</label></div>`).join('');
  f.classList.remove('was-validated');
  clearFieldErrors(f);
}

async function save(e) {
  e.preventDefault();
  const f = e.currentTarget;
  clearFieldErrors(f);
  f.classList.add('was-validated');
  if (!f.checkValidity()) return;
  const mfaRequiredRoles = $$('input[name="mfaRequiredRoles"]:checked', f).map((i) => i.value);
  const prevRoles = (loaded.global.security && loaded.global.security.mfaRequiredRoles) || [];
  if (prevRoles.includes('SUPER_ADMIN') && !mfaRequiredRoles.includes('SUPER_ADMIN')) {
    const { confirmed } = await confirmDialog({
      title: 'Turn off MFA for Super Administrators?',
      message: 'Super Administrators control payments, bank accounts and every admin account. Removing the MFA requirement significantly weakens platform security.',
      confirmText: 'Turn off anyway', danger: true,
    });
    if (!confirmed) return;
  }
  const payload = {
    public: {
      platformName: f.platformName.value.trim(),
      tagline: f.tagline.value.trim(),
      supportEmail: f.supportEmail.value.trim(),
      supportPhone: f.supportPhone.value.trim(),
    },
    global: {
      bankAccountMode: $$('input[name="bankAccountMode"]:checked', f)[0]?.value || 'PLATFORM',
      platformBankAccountId: f.platformBankAccountId.value || null,
      security: { mfaRequiredRoles },
    },
  };
  await withBusy($('#set-submit'), async () => {
    try {
      const res = await callFn('settingsUpdate', payload);
      loaded = { public: res.public, global: res.global };
      fill();
      toast.success(res.adminsUpdated ? `Settings saved. MFA requirement updated for ${res.adminsUpdated} administrator(s).` : 'Settings saved.');
      if (res.callerNowNeedsMfa) {
        toast.warning('Your role now requires two-step verification. Set it up to keep using the dashboard.');
        setTimeout(() => window.location.assign('/admin/security?enroll=required'), 1500);
      }
    } catch (err) {
      if (err.code === 'invalid-argument' && err.details && err.details.field && showFieldError(f, err.details.field, err.message)) return;
      toast.error(err);
    }
  }, 'Saving…');
}
