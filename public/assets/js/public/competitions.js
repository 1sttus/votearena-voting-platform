import { mountPublicLayout } from './layout.js';
import { listCompetitions } from './data.js';
import { competitionCard } from './cards.js';
import { competitionPhase } from '../ui/format.js';
import { loadingState, emptyState, errorState } from '../ui/states.js';
import { renderIcons } from '../../vendor/icons.js';

mountPublicLayout({ active: 'competitions' });

const params = new URLSearchParams(location.search);
let filter = ['OPEN', 'UPCOMING', 'COMPLETED'].includes(params.get('filter')) ? params.get('filter') : '';
let items = [];
let cursor = null;
let more = false;
const $ = (id) => document.getElementById(id);

const matches = (c) => {
  const p = competitionPhase(c);
  const term = $('cl-search').value.trim().toLowerCase();
  const phaseOk = !filter || (filter === 'COMPLETED' ? ['COMPLETED', 'CLOSED'].includes(p) : p === filter);
  return phaseOk && (!term || c.title.toLowerCase().includes(term));
};

function render() {
  document.querySelectorAll('#cl-filters [data-filter]').forEach((b) => {
    b.classList.toggle('active', b.dataset.filter === filter);
    b.setAttribute('aria-pressed', String(b.dataset.filter === filter));
  });
  const list = items.filter(matches);
  $('cl-list').innerHTML = list.map(competitionCard).join('');
  $('cl-state').innerHTML = list.length ? '' : emptyState('No competitions found', more ? 'Load more to search older competitions.' : 'Try another filter.', 'trophy');
  $('cl-more').hidden = !more;
  renderIcons($('main'));
}

async function loadMore() {
  $('cl-state').innerHTML = loadingState('Loading competitions…');
  renderIcons($('cl-state'));
  try {
    const page = await listCompetitions({ pageSize: 24, after: cursor });
    items = items.concat(page.items);
    cursor = page.last;
    more = page.more;
    render();
  } catch (err) {
    console.error(err);
    $('cl-state').innerHTML = errorState('We couldn’t load competitions. Check your connection and try again.', 'cl-retry');
    renderIcons($('cl-state'));
    $('cl-retry')?.addEventListener('click', loadMore);
  }
}

$('cl-filters').addEventListener('click', (e) => {
  const b = e.target.closest('[data-filter]');
  if (!b) return;
  filter = b.dataset.filter;
  history.replaceState(null, '', filter ? `?filter=${filter}` : location.pathname);
  render();
});
$('cl-search').addEventListener('input', render);
$('cl-more').addEventListener('click', loadMore);
loadMore();
