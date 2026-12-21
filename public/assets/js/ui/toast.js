/** Toast notifications (aria-live). toast.success('Saved'), toast.error(err), toast.warning('...'). */
import { renderIcons } from '../../vendor/icons.js';

let stack;
function ensureStack() {
  if (!stack) {
    stack = document.createElement('div');
    stack.className = 'va-toast-stack';
    stack.setAttribute('role', 'status');
    stack.setAttribute('aria-live', 'polite');
    document.body.appendChild(stack);
  }
  return stack;
}

function show(message, type = 'success', timeout = 5000) {
  const el = document.createElement('div');
  el.className = `va-toast ${type}`;
  const icon = { success: 'circle-check', error: 'circle-x', warning: 'triangle-alert' }[type] || 'info';
  el.innerHTML = `<i data-lucide="${icon}"></i><div class="va-toast-msg"></div><button type="button" aria-label="Dismiss"><i data-lucide="x"></i></button>`;
  el.querySelector('.va-toast-msg').textContent = message;
  const close = () => { el.classList.add('leaving'); setTimeout(() => el.remove(), 250); };
  el.querySelector('button').addEventListener('click', close);
  ensureStack().appendChild(el);
  renderIcons(el);
  if (timeout) setTimeout(close, type === 'error' ? timeout * 1.6 : timeout);
}

export const toast = {
  success: (m) => show(m, 'success'),
  warning: (m) => show(m, 'warning'),
  error: (m) => show(typeof m === 'string' ? m : (m && m.message) || 'Something went wrong.', 'error'),
};
