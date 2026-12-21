/** Loading, empty and error state markup used across tables and panels. */
import { escapeHtml } from './dom.js';

export const loadingState = (label = 'Loading…') => `
  <div class="va-state" role="status"><div class="va-state-icon"><i data-lucide="loader-circle" class="va-spin"></i></div>
  <div>${escapeHtml(label)}</div></div>`;

export const emptyState = (title, text = '', icon = 'inbox') => `
  <div class="va-state"><div class="va-state-icon"><i data-lucide="${icon}"></i></div>
  <h3>${escapeHtml(title)}</h3>${text ? `<p class="mb-0">${escapeHtml(text)}</p>` : ''}</div>`;

export const errorState = (text, retryId = '') => `
  <div class="va-state error" role="alert"><div class="va-state-icon"><i data-lucide="triangle-alert"></i></div>
  <h3>Couldn’t load this</h3><p>${escapeHtml(text)}</p>
  ${retryId ? `<button type="button" class="btn btn-soft btn-sm" id="${retryId}"><i data-lucide="refresh-cw"></i>Try again</button>` : ''}</div>`;
