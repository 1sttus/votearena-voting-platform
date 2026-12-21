/**
 * Voter session helpers. Voters are anonymous Firebase Auth users; the uid ties a submission to the
 * device that created it (Storage rules let only that uid upload its receipt). A short list of the
 * voter's own submissions is kept in localStorage so they can resume payment later. It holds no phone
 * number or email.
 */
import { auth } from '../core/firebase.js';
import { signInAnonymously } from '../../vendor/firebase.js';
import { html, raw } from '../ui/dom.js';
import { naira, number, SUBMISSION_LABEL } from '../ui/format.js';

const KEY = 'va.submissions.v1';

export async function ensureVoterSession() {
  await auth.authStateReady();
  if (!auth.currentUser) await signInAnonymously(auth);
  return auth.currentUser.uid;
}
export const currentUid = () => auth.currentUser?.uid || null;

export function savedSubmissions() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

export function saveSubmission(record) {
  const list = savedSubmissions().filter((s) => s.submissionId !== record.submissionId);
  list.unshift({ ...record, savedAt: Date.now() });
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, 20))); } catch { /* storage full or disabled */ }
}

export function updateSaved(submissionId, patch) {
  const rec = savedSubmissions().find((s) => s.submissionId === submissionId);
  if (rec) saveSubmission({ ...rec, ...patch });
}

/** Markup for the device's recent submissions (links back to the vote page to resume). */
export function recentList(list) {
  return html`<div class="list-group">${list.map((s) => raw(html`<a class="list-group-item list-group-item-action d-flex justify-content-between align-items-center gap-3 py-3" href="/vote?s=${s.submissionId}">
    <div class="min-w-0"><div class="fw-bold">${s.contestantName} <span class="text-muted small">#${s.contestantNumber}</span></div>
    <div class="small text-muted text-truncate">${s.competitionTitle} · ${number(s.voteQuantity)} votes · ${naira(s.amountMinor)}</div></div>
    <div class="text-end"><div class="va-mono small fw-bold">${s.paymentReference}</div><div class="small ${s.status === 'AWAITING_PAYMENT' ? 'text-danger' : 'text-muted'}">${s.status === 'AWAITING_PAYMENT' ? 'Payment needed' : SUBMISSION_LABEL[s.status] || s.status}</div></div></a>`))}</div>`;
}

