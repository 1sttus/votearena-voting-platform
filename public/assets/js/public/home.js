import { mountPublicLayout, setMeta, publicSettings } from './layout.js';
import { listCompetitions, featuredContestants, platformStats } from './data.js';
import { competitionCard, contestantCard } from './cards.js';
import { competitionPhase, number } from '../ui/format.js';
import { emptyState, errorState } from '../ui/states.js';
import { renderIcons } from '../../vendor/icons.js';

mountPublicLayout({ active: 'home' });
publicSettings().then((s) => { if (s.platformName) setMeta(null); });

const skeleton = (n) => Array.from({ length: n }, () => '<div class="col-sm-6 col-lg-4"><div class="va-skeleton" style="height:18rem;border-radius:1.25rem"></div></div>').join('');
document.getElementById('hm-active').innerHTML = skeleton(3);

async function load() {
  try {
    const { items } = await listCompetitions({ pageSize: 60 });
    const byPhase = (p) => items.filter((c) => competitionPhase(c) === p);
    const open = byPhase('OPEN').sort((a, b) => (b.featured === true) - (a.featured === true));
    const upcoming = byPhase('UPCOMING').sort((a, b) => a.startDate.toMillis() - b.startDate.toMillis());
    const done = items.filter((c) => ['COMPLETED', 'CLOSED'].includes(competitionPhase(c)));
    const fill = (id, list, max) => {
      document.getElementById(id).innerHTML = list.slice(0, max).map(competitionCard).join('');
      document.getElementById(`${id}-section`).hidden = !list.length;
    };
    document.getElementById('hm-active').innerHTML = open.length
      ? open.slice(0, 6).map(competitionCard).join('')
      : `<div class="col-12">${emptyState('No competitions are open for voting right now', upcoming.length ? 'Check the upcoming competitions below.' : 'Please check back soon.', 'trophy')}</div>`;
    fill('hm-upcoming', upcoming, 3);
    fill('hm-completed', done, 3);
    const openIds = new Set(open.map((c) => c.id));
    const featured = await featuredContestants(8).catch(() => []);
    if (featured.length) {
      document.getElementById('hm-contestants-section').hidden = false;
      document.getElementById('hm-contestants').innerHTML = featured.map((k) => contestantCard(k, { canVote: openIds.has(k.competitionId), showCompetition: true })).join('');
    }
  } catch (err) {
    document.getElementById('hm-active').innerHTML = `<div class="col-12">${errorState('We couldn’t load competitions. Check your connection and refresh.')}</div>`;
    console.error(err);
  }
  renderIcons(document.getElementById('main'));
}

async function stats() {
  const s = await platformStats();
  Object.entries(s).forEach(([k, v]) => {
    const el = document.querySelector(`[data-stat="${k}"]`);
    if (el) el.textContent = v == null ? '—' : number(v);
  });
}

load();
stats();
