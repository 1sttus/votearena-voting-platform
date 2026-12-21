import { mountPublicLayout, setMeta } from './layout.js';
import { competitionBySlug, contestantBySlug } from './data.js';
import { ordinal, showRank } from './cards.js';
import { html, raw, initials } from '../ui/dom.js';
import { naira, number, competitionPhase, phaseBadge, safeUrl, SOCIAL_META } from '../ui/format.js';
import { emptyState, errorState } from '../ui/states.js';
import { toast } from '../ui/toast.js';
import { renderIcons } from '../../vendor/icons.js';

mountPublicLayout({ active: 'competitions' });
const root = document.getElementById('kp-root');
const parts = location.pathname.split('/'); // /competition/{slug}/contestant/{slug}
const compSlug = decodeURIComponent(parts[2] || '');
const slug = decodeURIComponent(parts[4] || '');
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function notFound() {
  setMeta('Contestant not found');
  root.innerHTML = `<section class="va-section"><div class="container">${emptyState('Contestant not found', 'They may no longer be in this competition, or the link is incorrect.', 'user')}<div class="text-center"><a class="btn btn-primary" href="/competitions">Browse competitions</a></div></div></section>`;
  renderIcons(root);
}

async function main() {
  if (!SLUG.test(compSlug) || !SLUG.test(slug)) return notFound();
  let c;
  let k;
  try {
    [c, k] = await Promise.all([competitionBySlug(compSlug), contestantBySlug(compSlug, slug)]);
  } catch (err) {
    console.error(err);
    root.innerHTML = `<section class="va-section"><div class="container">${errorState('We couldn’t load this profile. Check your connection and refresh.')}</div></section>`;
    renderIcons(root);
    return;
  }
  if (!c || !k) return notFound();
  setMeta(`${k.fullName} · ${c.title}`, k.biography || `Vote for ${k.fullName} in ${c.title}.`);
  const canVote = competitionPhase(c) === 'OPEN';
  const socials = Object.entries(k.socialLinks || {}).map(([key, url]) => [key, safeUrl(url)]).filter(([, url]) => url);
  root.innerHTML = html`
    <section class="va-section pt-4">
      <div class="container">
        <nav aria-label="Breadcrumb" class="small mb-4"><a class="text-decoration-none" href="/competition/${c.slug}"><i data-lucide="arrow-left"></i> ${c.title}</a></nav>
        <div class="row g-5">
          <div class="col-md-5 col-lg-4">
            <div class="va-contestant-card"><div class="photo">${k.photoUrl ? raw(html`<img src="${k.photoUrl}" alt="${k.fullName}">`) : initials(k.fullName)}
              <span class="num">#${k.contestantNumber}</span>${showRank(k) ? raw(html`<span class="rank">${ordinal(k.rank)}</span>`) : ''}</div></div>
          </div>
          <div class="col-md-7 col-lg-8">
            <div class="mb-2">${raw(phaseBadge(c))}</div>
            <h1 class="mb-1">${k.fullName}</h1>
            <p class="text-muted mb-4">Contestant #${k.contestantNumber}${k.category ? ` · ${k.category}` : ''} · ${c.title}</p>
            <div class="row g-3 mb-4">
              ${typeof k.voteTotal === 'number' ? raw(html`<div class="col-6 col-lg-4"><div class="va-card"><div class="va-card-body"><div class="va-stat-label">Verified votes</div><div class="va-stat-value">${number(k.voteTotal)}</div></div></div></div>`) : ''}
              ${showRank(k) ? raw(html`<div class="col-6 col-lg-4"><div class="va-card"><div class="va-card-body"><div class="va-stat-label">Current rank</div><div class="va-stat-value">${ordinal(k.rank)}</div></div></div></div>`) : ''}
              <div class="col-6 col-lg-4"><div class="va-card"><div class="va-card-body"><div class="va-stat-label">Price per vote</div><div class="va-stat-value">${naira(c.pricePerVoteMinor)}</div></div></div></div>
            </div>
            <div class="d-flex flex-wrap gap-2 mb-4">
              ${canVote ? raw(html`<a class="btn btn-primary btn-lg" href="/vote?competition=${c.id}&contestant=${k.contestantId}"><i data-lucide="vote"></i>Vote for ${k.fullName.split(' ')[0]}</a>`) : raw('<span class="btn btn-soft btn-lg disabled" aria-disabled="true"><i data-lucide="lock"></i>Voting is not open</span>')}
              <button class="btn btn-soft btn-lg" id="kp-share" type="button"><i data-lucide="share-2"></i>Share</button>
            </div>
            ${k.biography ? raw(html`<h2 class="h5">About</h2><p style="white-space:pre-line">${k.biography}</p>`) : ''}
            ${socials.length ? raw(html`<div class="d-flex flex-wrap gap-2 mt-3">${socials.map(([key, url]) => raw(html`<a class="btn btn-soft btn-sm" href="${url}" target="_blank" rel="noopener nofollow"><i data-lucide="${(SOCIAL_META[key] || {}).icon || 'globe'}"></i>${(SOCIAL_META[key] || {}).label || key}</a>`))}</div>`) : ''}
          </div>
        </div>
      </div>
    </section>`;
  document.getElementById('kp-share').addEventListener('click', async () => {
    const data = { title: `Vote for ${k.fullName}`, text: `Support ${k.fullName} (#${k.contestantNumber}) in ${c.title} on VoteArena`, url: location.href };
    try {
      if (navigator.share) await navigator.share(data);
      else { await navigator.clipboard.writeText(location.href); toast.success('Profile link copied.'); }
    } catch { /* share cancelled */ }
  });
  renderIcons(root);
}

main();
