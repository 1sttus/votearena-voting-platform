/** Card markup for competitions and contestants on the public site (all text escaped). */
import { html, raw, initials } from '../ui/dom.js';
import { naira, number, formatDate, competitionPhase, phaseBadge } from '../ui/format.js';

export function competitionCard(c) {
  const phase = competitionPhase(c);
  const when = phase === 'UPCOMING' ? `Opens ${formatDate(c.startDate)}` : phase === 'OPEN' ? `Closes ${formatDate(c.endDate)}` : `Ended ${formatDate(c.endDate)}`;
  return html`<div class="col-sm-6 col-lg-4"><a class="va-comp-card" href="/competition/${c.slug}">
    <div class="cover">${c.bannerUrl ? raw(html`<img src="${c.bannerUrl}" alt="" loading="lazy">`) : ''}${raw(phaseBadge(c))}
      ${c.logoUrl ? raw(html`<img class="logo" src="${c.logoUrl}" alt="" loading="lazy">`) : ''}</div>
    <div class="body"><h3>${c.title}</h3>
      <p class="small text-muted mb-1">${(c.description || '').slice(0, 120)}${(c.description || '').length > 120 ? '…' : ''}</p>
      <div class="meta"><span><i data-lucide="calendar"></i> ${when}</span><span><i data-lucide="users"></i> ${number(c.contestantCount)} contestants</span><span><i data-lucide="banknote"></i> ${naira(c.pricePerVoteMinor)}/vote</span></div>
    </div></a></div>`;
}

export function contestantCard(k, { competitionSlug, canVote, showCompetition = false } = {}) {
  const slug = competitionSlug || k.competitionSlug;
  const profile = `/competition/${slug}/contestant/${k.slug}`;
  return html`<div class="col-6 col-md-4 col-xl-3"><article class="va-contestant-card">
    <a class="photo text-decoration-none" href="${profile}" aria-label="View ${k.fullName}'s profile">
      ${k.photoUrl ? raw(html`<img src="${k.photoUrl}" alt="${k.fullName}" loading="lazy">`) : initials(k.fullName)}
      <span class="num">#${k.contestantNumber}</span>${showRank(k) ? raw(html`<span class="rank" aria-label="Rank ${k.rank}">${ordinal(k.rank)}</span>`) : ''}
    </a>
    <div class="body">
      <h3><a class="text-reset text-decoration-none" href="${profile}">${k.fullName}</a></h3>
      ${showCompetition ? raw(html`<div class="small text-muted text-truncate">${k.competitionTitle}</div>`) : ''}
      ${k.category ? raw(html`<div class="small text-muted">${k.category}</div>`) : ''}
      ${typeof k.voteTotal === 'number' ? raw(html`<div class="small fw-bold text-success"><i data-lucide="badge-check"></i> ${number(k.voteTotal)} votes</div>`) : ''}
      <div class="mt-auto pt-2 d-flex gap-2">
        ${canVote ? raw(html`<a class="btn btn-primary btn-sm flex-grow-1" href="/vote?competition=${k.competitionId}&contestant=${k.contestantId}"><i data-lucide="vote"></i>Vote</a>`) : ''}
        <a class="btn btn-soft btn-sm ${canVote ? '' : 'flex-grow-1'}" href="${profile}">Profile</a>
      </div>
    </div></article></div>`;
}

export function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

/** Ranks only mean something once votes exist — with no votes every contestant would be “1st”. */
export const showRank = (k) => Boolean(k.rank) && (k.voteTotal || 0) > 0;
