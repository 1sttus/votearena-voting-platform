/**
 * Public site chrome: header navigation and footer, filled with the public platform settings.
 * Every public page has <header id="va-header"></header> and <footer id="va-footer"></footer>.
 */
import { db } from '../core/firebase.js';
import { html, raw } from '../ui/dom.js';
import { renderIcons } from '../../vendor/icons.js';
import { doc, getDoc } from '../../vendor/firebase.js';

const LINKS = [
  { id: 'home', href: '/', label: 'Home' },
  { id: 'competitions', href: '/competitions', label: 'Competitions' },
  { id: 'how', href: '/how-to-vote', label: 'How to vote' },
  { id: 'status', href: '/status', label: 'Check vote status' },
];

let settingsPromise;
export function publicSettings() {
  settingsPromise ||= getDoc(doc(db, 'platform_settings', 'public'))
    .then((s) => (s.exists() ? s.data() : {}))
    .catch(() => ({}));
  return settingsPromise;
}

export function mountPublicLayout({ active } = {}) {
  const header = document.getElementById('va-header');
  const footer = document.getElementById('va-footer');
  if (header) {
    header.className = 'va-public-nav';
    header.innerHTML = html`
      <a class="visually-hidden-focusable" href="#main">Skip to content</a>
      <nav class="navbar navbar-expand-lg navbar-dark container py-3" aria-label="Main">
        <a href="/" class="va-brand text-white me-4"><span class="va-brand-mark"><i data-lucide="vote"></i></span><span>Vote<span class="accent">Arena</span></span></a>
        <button class="navbar-toggler" type="button" data-bs-toggle="collapse" data-bs-target="#va-nav" aria-controls="va-nav" aria-expanded="false" aria-label="Toggle navigation"><i data-lucide="menu"></i></button>
        <div class="collapse navbar-collapse" id="va-nav">
          <ul class="navbar-nav me-auto gap-lg-1">
            ${LINKS.map((l) => raw(html`<li class="nav-item"><a class="nav-link ${l.id === active ? 'active' : ''}" href="${l.href}" ${l.id === active ? raw('aria-current="page"') : ''}>${l.label}</a></li>`))}
          </ul>
          <a class="btn btn-gold mt-2 mt-lg-0" href="/competitions?filter=OPEN"><i data-lucide="vote"></i>Vote now</a>
        </div>
      </nav>`;
  }
  if (footer) {
    footer.className = 'va-public-footer pt-5 pb-4';
    footer.innerHTML = html`
      <div class="container">
        <div class="row g-4 mb-4">
          <div class="col-lg-5">
            <a href="/" class="va-brand text-white mb-3"><span class="va-brand-mark"><i data-lucide="vote"></i></span><span data-platform-name>VoteArena</span></a>
            <p class="small mb-0" data-tagline>Every Vote Counts. Every Contestant Matters.</p>
          </div>
          <div class="col-6 col-lg-2"><div class="text-white fw-bold mb-2">Vote</div>
            <ul class="list-unstyled small d-grid gap-1"><li><a href="/competitions">Competitions</a></li><li><a href="/how-to-vote">How to vote</a></li><li><a href="/status">Check vote status</a></li></ul></div>
          <div class="col-6 col-lg-2"><div class="text-white fw-bold mb-2">Legal</div>
            <ul class="list-unstyled small d-grid gap-1"><li><a href="/terms">Terms of voting</a></li><li><a href="/privacy">Privacy policy</a></li></ul></div>
          <div class="col-lg-3"><div class="text-white fw-bold mb-2">Support</div>
            <ul class="list-unstyled small d-grid gap-1" data-support><li class="text-white-50">Contact details coming soon.</li></ul></div>
        </div>
        <div class="d-flex flex-column flex-md-row justify-content-between gap-2 small border-top border-secondary-subtle pt-3" style="--bs-border-opacity:.15">
          <span>© ${new Date().getFullYear()} <span data-platform-name>VoteArena</span>. All rights reserved.</span>
          <a href="/admin/login">Administrator sign in</a>
        </div>
      </div>`;
  }
  renderIcons(document);
  publicSettings().then((s) => {
    if (s.platformName) document.querySelectorAll('[data-platform-name]').forEach((el) => { el.textContent = s.platformName; });
    if (s.tagline) document.querySelectorAll('[data-tagline]').forEach((el) => { el.textContent = s.tagline; });
    const support = document.querySelector('[data-support]');
    if (support && (s.supportEmail || s.supportPhone)) {
      support.innerHTML = [
        s.supportEmail ? html`<li><a href="mailto:${s.supportEmail}"><i data-lucide="mail"></i> ${s.supportEmail}</a></li>` : '',
        s.supportPhone ? html`<li><a href="tel:${s.supportPhone.replace(/[^+\d]/g, '')}"><i data-lucide="phone"></i> ${s.supportPhone}</a></li>` : '',
      ].join('');
      renderIcons(support);
    }
  });
}

export function setMeta(title, description) {
  document.title = title ? `${title} · VoteArena` : 'VoteArena — Every Vote Counts. Every Contestant Matters.';
  if (description) document.querySelector('meta[name="description"]')?.setAttribute('content', description.slice(0, 160));
}
