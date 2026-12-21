import { mountPublicLayout, setMeta } from './layout.js';
import { competitionBySlug, contestantsOf } from './data.js';
import { contestantCard, ordinal, showRank } from './cards.js';
import { startCountdown } from './countdown.js';
import { html, raw, initials, formatDateTime } from '../ui/dom.js';
import { naira, number, competitionPhase, phaseBadge, toDate } from '../ui/format.js';
import { emptyState, errorState } from '../ui/states.js';
import { renderIcons } from '../../vendor/icons.js';

mountPublicLayout({ active: 'competitions' });
const root = document.getElementById('cp-root');
const slug = decodeURIComponent(location.pathname.split('/')[2] || '');

function notFound() {
  setMeta('Competition not found');
  root.innerHTML = `<section class="va-section"><div class="container">${emptyState('Competition not found', 'It may have been unpublished or the link is incorrect.', 'trophy')}<div class="text-center"><a class="btn btn-primary" href="/competitions">Browse competitions</a></div></div></section>`;
  renderIcons(root);
}

async function main() {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return notFound();
  let c;
  let contestants;
  try {
    c = await competitionBySlug(slug);
    if (!c) return notFound();
    contestants = await contestantsOf(c.id);
  } catch (err) {
    console.error(err);
    root.innerHTML = `<section class="va-section"><div class="container">${errorState('We couldn’t load this competition. Check your connection and refresh.')}</div></section>`;
    renderIcons(root);
    return;
  }
  setMeta(c.title, c.description);
  const phase = competitionPhase(c);
  const canVote = phase === 'OPEN';
  const hasCounts = contestants.some((k) => typeof k.voteTotal === 'number');
  const totalVotes = contestants.reduce((a, k) => a + (k.voteTotal || 0), 0);
  const categories = [...new Set(contestants.map((k) => k.category).filter(Boolean))];

  root.innerHTML = html`
    <section class="va-comp-hero">
      ${c.bannerUrl ? raw(html`<div class="banner" style="background-image:url('${encodeURI(c.bannerUrl)}')"></div>`) : ''}
      <div class="container inner">
        <nav aria-label="Breadcrumb" class="small mb-3"><a class="text-white-50 text-decoration-none" href="/competitions"><i data-lucide="arrow-left"></i> All competitions</a></nav>
        <div class="row g-4 align-items-end">
          <div class="col-lg-7">
            <div class="d-flex align-items-center gap-3 mb-3">${c.logoUrl ? raw(html`<img class="logo" src="${c.logoUrl}" alt="">`) : ''}<div>${raw(phaseBadge(c))}</div></div>
            <h1 class="mb-3">${c.title}</h1>
            <div class="va-hero-stats">
              <div><strong>${number(contestants.length)}</strong><span>Contestants</span></div>
              <div><strong>${naira(c.pricePerVoteMinor)}</strong><span>Per vote</span></div>
              ${hasCounts ? raw(html`<div><strong>${number(totalVotes)}</strong><span>Verified votes</span></div>`) : ''}
            </div>
          </div>
          <div class="col-lg-5">
            ${phase === 'UPCOMING' || phase === 'OPEN' ? raw(html`<div class="small text-white-50 mb-2">${phase === 'OPEN' ? 'Voting closes in' : 'Voting opens in'}</div><div class="va-countdown mb-3" id="cp-countdown" aria-live="off"></div>`) : ''}
            ${canVote ? raw('<a class="btn btn-gold btn-lg" href="#contestants"><i data-lucide="vote"></i>Vote for a contestant</a>') : ''}
            ${phase === 'CLOSED' ? raw('<p class="text-white-50 mb-0">Voting has closed. Final results will be announced by the organisers.</p>') : ''}
          </div>
        </div>
      </div>
    </section>

    <section class="va-section" id="contestants">
      <div class="container">
        <div class="row g-5">
          <div class="col-lg-8">
            <div class="va-section-head"><div><div class="va-eyebrow">${canVote ? 'Choose who to support' : 'Meet the contestants'}</div><h2>Contestants</h2></div>
              <div class="d-flex gap-2 flex-wrap">
                ${categories.length ? raw(html`<select class="form-select form-select-sm" id="cp-cat" aria-label="Filter by category" style="width:auto;min-width:11rem"><option value="">All categories</option>${categories.map((x) => raw(html`<option>${x}</option>`))}</select>`) : ''}
                <input class="form-control form-control-sm" type="search" id="cp-search" placeholder="Name or number" aria-label="Search contestants" style="width:12rem">
              </div></div>
            <div class="row g-3" id="cp-grid"></div>
            <div id="cp-empty"></div>
          </div>
          <aside class="col-lg-4">
            ${hasCounts ? raw(html`<div class="va-card mb-4"><div class="va-card-header"><h2><i data-lucide="medal"></i> ${contestants.some((k) => k.rank) ? 'Leaderboard' : 'Vote totals'}</h2></div>${totalVotes ? '' : raw('<div class="va-card-body small text-muted border-bottom">No verified votes yet — be the first to vote.</div>')}<div id="cp-leaders"></div>
              <div class="va-card-body small text-muted border-top">Only verified (approved) votes are counted.</div></div>`) : raw('<div class="alert alert-light border small"><i data-lucide="eye-off"></i> Vote totals for this competition are hidden until results are announced.</div>')}
            <div class="va-card mb-4"><div class="va-card-header"><h2><i data-lucide="info"></i> Voting details</h2></div><div class="va-card-body">
              <dl class="va-kv">
                <dt>Voting opens</dt><dd>${formatDateTime(c.startDate)}</dd>
                <dt>Voting closes</dt><dd>${formatDateTime(c.endDate)}</dd>
                <dt>Price per vote</dt><dd>${naira(c.pricePerVoteMinor)}</dd>
                <dt>Votes per order</dt><dd>${number(c.minVoteQuantity)} – ${number(c.maxVoteQuantity)}</dd>
                <dt>Payment</dt><dd>Bank transfer, verified manually</dd>
              </dl></div></div>
            <div class="va-card"><div class="va-card-header"><h2><i data-lucide="list-checks"></i> How to vote</h2></div><div class="va-card-body small">
              <ol class="ps-3 mb-3 d-grid gap-1"><li>Tap <strong>Vote</strong> on a contestant.</li><li>Choose the number of votes and enter your details.</li><li>Transfer the exact amount to the account shown.</li><li>Submit your bank transaction reference and receipt.</li><li>Votes count once your payment is verified.</li></ol>
              <a href="/how-to-vote">Read the full guide</a></div></div>
          </aside>
        </div>
        ${c.description ? raw(html`<div class="va-card mt-5"><div class="va-card-header"><h2><i data-lucide="file-text"></i> About this competition</h2></div><div class="va-card-body"><p class="mb-0" style="white-space:pre-line">${c.description}</p></div></div>`) : ''}
      </div>
    </section>`;

  const renderGrid = () => {
    const term = document.getElementById('cp-search').value.trim().toLowerCase();
    const cat = document.getElementById('cp-cat')?.value || '';
    const list = contestants.filter((k) => (!cat || k.category === cat) && (!term || k.fullName.toLowerCase().includes(term) || String(k.contestantNumber) === term.replace('#', '')));
    document.getElementById('cp-grid').innerHTML = list.map((k) => contestantCard(k, { competitionSlug: c.slug, canVote })).join('').replaceAll('col-6 col-md-4 col-xl-3', 'col-6 col-md-4');
    document.getElementById('cp-empty').innerHTML = list.length ? '' : emptyState(contestants.length ? 'No matching contestants' : 'Contestants will be announced soon', '', 'users');
    renderIcons(root);
  };
  document.getElementById('cp-search').addEventListener('input', renderGrid);
  document.getElementById('cp-cat')?.addEventListener('change', renderGrid);
  renderGrid();

  if (hasCounts) {
    const top = [...contestants].sort((a, b) => (b.voteTotal || 0) - (a.voteTotal || 0) || a.contestantNumber - b.contestantNumber).slice(0, 10);
    const max = Math.max(1, ...top.map((k) => k.voteTotal || 0));
    document.getElementById('cp-leaders').innerHTML = top.map((k) => html`
      <a class="va-leader-row text-reset text-decoration-none" href="/competition/${c.slug}/contestant/${k.slug}">
        <span class="va-leader-pos">${showRank(k) ? ordinal(k.rank) : `#${k.contestantNumber}`}</span>
        ${k.photoUrl ? raw(html`<img class="va-thumb" src="${k.photoUrl}" alt="" loading="lazy">`) : raw(html`<span class="va-thumb">${initials(k.fullName)}</span>`)}
        <span class="flex-grow-1 min-w-0"><span class="d-block fw-bold text-truncate">${k.fullName}</span>
          <span class="va-leader-bar d-block mt-1"><div style="width:${Math.round(((k.voteTotal || 0) / max) * 100)}%"></div></span></span>
        <span class="fw-bold small text-nowrap">${number(k.voteTotal)}</span></a>`).join('') || emptyState('No votes yet', '', 'medal');
  }

  const cd = document.getElementById('cp-countdown');
  if (cd) {
    const target = toDate(phase === 'OPEN' ? c.endDate : c.startDate).getTime();
    startCountdown(cd, target, { onDone: () => setTimeout(() => location.reload(), 1500) });
  }
  renderIcons(root);
}

main();
