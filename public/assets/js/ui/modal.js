/**
 * Promise-based dialogs built on Bootstrap's Modal.
 *   const { confirmed, reason } = await confirmDialog({ title, message, confirmText, danger, requireReason })
 *   openModal({ title, body, footer, size }) → { el, modal, close }
 */
/* global bootstrap */
import { escapeHtml } from './dom.js';
import { renderIcons } from '../../vendor/icons.js';

export function openModal({ title, body, footer = '', size = '', staticBackdrop = false }) {
  const el = document.createElement('div');
  el.className = 'modal fade';
  el.tabIndex = -1;
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('role', 'dialog');
  const titleId = `m-${Math.random().toString(36).slice(2)}`;
  el.setAttribute('aria-labelledby', titleId);
  el.innerHTML = `
    <div class="modal-dialog modal-dialog-centered modal-dialog-scrollable ${size}">
      <div class="modal-content">
        <div class="modal-header"><h2 class="modal-title" id="${titleId}">${escapeHtml(title)}</h2>
          <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button></div>
        <div class="modal-body">${body}</div>
        ${footer ? `<div class="modal-footer">${footer}</div>` : ''}
      </div>
    </div>`;
  document.body.appendChild(el);
  renderIcons(el);
  const modal = new bootstrap.Modal(el, staticBackdrop ? { backdrop: 'static', keyboard: false } : {});
  el.addEventListener('hidden.bs.modal', () => { modal.dispose(); el.remove(); });
  modal.show();
  return { el, modal, close: () => modal.hide() };
}

export function confirmDialog({ title, message, confirmText = 'Confirm', danger = false, requireReason = false, reasonLabel = 'Reason', reasonMin = 5 }) {
  return new Promise((resolve) => {
    let settled = false;
    const body = `
      <p class="mb-${requireReason ? '3' : '0'}">${escapeHtml(message)}</p>
      ${requireReason ? `<label class="form-label" for="va-reason">${escapeHtml(reasonLabel)}</label>
        <textarea id="va-reason" class="form-control" rows="3" maxlength="500" required></textarea>
        <div class="invalid-feedback">Please give a reason (at least ${reasonMin} characters).</div>` : ''}`;
    const footer = `<button type="button" class="btn btn-soft" data-bs-dismiss="modal">Cancel</button>
      <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-confirm>${escapeHtml(confirmText)}</button>`;
    const { el, close } = openModal({ title, body, footer });
    el.querySelector('[data-confirm]').addEventListener('click', () => {
      let reason = '';
      if (requireReason) {
        const input = el.querySelector('#va-reason');
        reason = input.value.trim();
        if (reason.length < reasonMin) { input.classList.add('is-invalid'); input.focus(); return; }
      }
      settled = true;
      resolve({ confirmed: true, reason });
      close();
    });
    el.addEventListener('hidden.bs.modal', () => { if (!settled) resolve({ confirmed: false, reason: '' }); });
  });
}
