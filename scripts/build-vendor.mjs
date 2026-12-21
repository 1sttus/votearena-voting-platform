#!/usr/bin/env node
/**
 * Builds self-hosted third-party assets into public/assets/vendor/ (git-ignored):
 *  - firebase.js  : tree-shaken ES module of the Firebase JS SDK functions VoteArena uses
 *  - qrcode.js    : local QR rendering for TOTP enrolment (MFA secrets never leave the browser)
 *  - bootstrap.min.css / bootstrap.bundle.min.js
 *  - icons.js     : only the Lucide icons VoteArena uses (add names to ICONS below)
 *  - fonts/manrope/ (latin + latin-ext variable font)
 * Self-hosting keeps the Content-Security-Policy tight (script-src 'self').
 */
import { build } from 'esbuild';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nm = (...p) => path.join(root, 'node_modules', ...p);
const out = path.join(root, 'public/assets/vendor');

await rm(out, { recursive: true, force: true });
await mkdir(path.join(out, 'fonts/manrope'), { recursive: true });

const firebaseEntry = `
export { initializeApp } from 'firebase/app';
export {
  getAuth, connectAuthEmulator, onAuthStateChanged, signInWithEmailAndPassword, signOut,
  sendPasswordResetEmail, getMultiFactorResolver, multiFactor, TotpMultiFactorGenerator, TotpSecret,
  reauthenticateWithCredential, EmailAuthProvider, updatePassword, browserSessionPersistence,
  setPersistence, signInAnonymously,
} from 'firebase/auth';
export {
  getFirestore, connectFirestoreEmulator, collection, doc, getDoc, getDocs, query, where, orderBy,
  limit, startAfter, documentId, getCountFromServer, getAggregateFromServer, sum, Timestamp,
} from 'firebase/firestore';
export { getFunctions, connectFunctionsEmulator, httpsCallable } from 'firebase/functions';
export { getStorage, connectStorageEmulator, ref as storageRef, uploadBytesResumable, getDownloadURL } from 'firebase/storage';
export { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
`;

await build({
  stdin: { contents: firebaseEntry, resolveDir: root, sourcefile: 'firebase-entry.js' },
  bundle: true, format: 'esm', minify: true, target: 'es2020', legalComments: 'none',
  outfile: path.join(out, 'firebase.js'), logLevel: 'warning',
});

await build({
  stdin: { contents: `import QRCode from 'qrcode'; export const toDataURL = QRCode.toDataURL;`, resolveDir: root, sourcefile: 'qr-entry.js' },
  bundle: true, format: 'esm', minify: true, target: 'es2020', platform: 'browser', legalComments: 'none',
  outfile: path.join(out, 'qrcode.js'), logLevel: 'warning',
});

// Chart.js (admin dashboard), tree-shaken to the controllers the dashboard uses.
await build({
  stdin: {
    contents: `import { Chart, LineController, BarController, LineElement, BarElement, PointElement, LinearScale, CategoryScale, Filler, Tooltip } from 'chart.js';
Chart.register(LineController, BarController, LineElement, BarElement, PointElement, LinearScale, CategoryScale, Filler, Tooltip);
export { Chart };`,
    resolveDir: root, sourcefile: 'chart-entry.js',
  },
  bundle: true, format: 'esm', minify: true, target: 'es2020', legalComments: 'none',
  outfile: path.join(out, 'chart.js'), logLevel: 'warning',
});

await cp(nm('bootstrap/dist/css/bootstrap.min.css'), path.join(out, 'bootstrap.min.css'));
await cp(nm('bootstrap/dist/js/bootstrap.bundle.min.js'), path.join(out, 'bootstrap.bundle.min.js'));
// Lucide icons used by the UI (PascalCase export names). Referenced in HTML as data-lucide="kebab-name".
const ICONS = [
  'LayoutDashboard', 'Users', 'ShieldCheck', 'Settings', 'LogOut', 'LogIn', 'Menu', 'X', 'Plus', 'Pencil', 'Ban',
  'RotateCcw', 'Link', 'Copy', 'Search', 'Eye', 'EyeOff', 'KeyRound', 'Lock', 'Mail', 'TriangleAlert', 'CircleCheck',
  'Info', 'LoaderCircle', 'Trophy', 'Vote', 'ChevronRight', 'ChevronLeft', 'Smartphone', 'User', 'RefreshCw', 'Crown',
  'BadgeCheck', 'ScrollText', 'ArrowLeft', 'Inbox', 'Fingerprint', 'Building2', 'Trash2', 'Save', 'ShieldAlert',
  'Sparkles', 'CircleX', 'Clock', 'Calendar', 'CalendarClock', 'Image', 'Upload', 'Banknote', 'Wallet', 'Receipt',
  'Phone', 'Share2', 'Filter', 'Star', 'Medal', 'Timer', 'ExternalLink', 'CircleDollarSign', 'ListChecks', 'CreditCard',
  'Hash', 'Archive', 'Play', 'Square', 'Globe', 'UserPlus', 'UserCheck', 'UserX', 'ChartColumn', 'ChartLine',
  'AtSign', 'Music2', 'Camera', 'Video', 'Award', 'ArrowRight', 'Check', 'FileText', 'Hourglass',
  'MessageCircle', 'CircleHelp', 'Landmark', 'Send', 'History', 'MonitorSmartphone', 'Flag', 'CircleSlash', 'Table',
  'Undo2', 'FlagOff', 'Scale', 'Diff', 'ClipboardCheck', 'Scroll',
];
await build({
  stdin: {
    contents: `import { createIcons, ${ICONS.join(', ')} } from 'lucide';
const icons = { ${ICONS.join(', ')} };
export function renderIcons(root) { createIcons({ icons, root: root || document, attrs: { 'aria-hidden': 'true' } }); }`,
    resolveDir: root, sourcefile: 'icons-entry.js',
  },
  bundle: true, format: 'esm', minify: true, target: 'es2020', legalComments: 'none',
  outfile: path.join(out, 'icons.js'), logLevel: 'warning',
});

const fontDir = nm('@fontsource-variable/manrope/files');
const fonts = ['latin', 'latin-ext'];
let css = '';
for (const subset of fonts) {
  const file = `manrope-${subset}-wght-normal.woff2`;
  await cp(path.join(fontDir, file), path.join(out, 'fonts/manrope', file));
  const range = subset === 'latin'
    ? 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+20A6,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD'
    : 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF';
  css += `@font-face{font-family:'Manrope';font-style:normal;font-display:swap;font-weight:200 800;src:url(./${file}) format('woff2-variations');unicode-range:${range};}\n`;
}
await writeFile(path.join(out, 'fonts/manrope/manrope.css'), css);
console.log('✔ vendor assets built →', path.relative(root, out));
