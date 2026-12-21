/** Small DOM helpers. All dynamic text goes through escapeHtml or textContent — never raw innerHTML. */

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Tagged template that escapes interpolations: html`<b>${name}</b>`. Use raw() to opt out. */
export function html(strings, ...values) {
  return strings.reduce((out, s, i) => {
    if (i >= values.length) return out + s;
    const v = values[i];
    const rendered = Array.isArray(v) ? v.map((x) => (x && x.__raw ? x.value : escapeHtml(x))).join('')
      : v && v.__raw ? v.value : escapeHtml(v);
    return out + s + rendered;
  }, '');
}
export const raw = (value) => ({ __raw: true, value: String(value) });

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function initials(name) {
  return String(name || '?').trim().split(/\s+/).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';
}

const dateFmt = new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
export function formatDateTime(value) {
  if (!value) return '—';
  const d = typeof value.toDate === 'function' ? value.toDate() : new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : dateFmt.format(d);
}

export function relativeTime(value) {
  if (!value) return 'never';
  const d = typeof value.toDate === 'function' ? value.toDate() : new Date(value);
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 60) return 'just now';
  const units = [[60, 'minute'], [3600, 'hour'], [86400, 'day'], [604800, 'week'], [2592000, 'month'], [31536000, 'year']];
  let unit = units[0];
  for (const u of units) if (s >= u[0]) unit = u;
  const n = Math.floor(s / unit[0]);
  return `${n} ${unit[1]}${n === 1 ? '' : 's'} ago`;
}

/** Disable a button and show a spinner while an async action runs. */
export async function withBusy(button, fn, busyLabel = 'Working…') {
  const original = button.innerHTML;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.innerHTML = `<span class="spinner-border spinner-border-sm" aria-hidden="true"></span><span>${escapeHtml(busyLabel)}</span>`;
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    button.innerHTML = original;
  }
}

/** Mark invalid fields from a server-side ValidationError ({details:{field}}) or a client check. */
export function showFieldError(form, field, message) {
  const input = form.querySelector(`[name="${CSS.escape(field)}"]`);
  if (!input) return false;
  input.classList.add('is-invalid');
  let fb = input.parentElement.querySelector('.invalid-feedback');
  if (!fb) {
    fb = document.createElement('div');
    fb.className = 'invalid-feedback';
    input.parentElement.appendChild(fb);
  }
  fb.textContent = message;
  input.addEventListener('input', () => input.classList.remove('is-invalid'), { once: true });
  return true;
}

export function clearFieldErrors(form) {
  form.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));
}
