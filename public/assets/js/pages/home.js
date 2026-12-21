import { renderIcons } from '../../vendor/icons.js';
import { db } from '../core/firebase.js';
import { doc, getDoc } from '../../vendor/firebase.js';

renderIcons();
document.getElementById('year').textContent = new Date().getFullYear();

// Public platform settings (readable by anyone under firestore.rules).
getDoc(doc(db, 'platform_settings', 'public')).then((s) => {
  if (!s.exists()) return;
  const d = s.data();
  if (d.platformName) document.getElementById('platform-name').textContent = d.platformName;
  const parts = [d.supportEmail, d.supportPhone].filter(Boolean);
  document.getElementById('support').textContent = parts.length ? `Support: ${parts.join(' · ')}` : '';
}).catch(() => {});
