import { mountPublicLayout } from './layout.js';

const active = { '/how-to-vote': 'how' }[location.pathname.replace(/\.html$/, '')] || '';
mountPublicLayout({ active });
