/**
 * Firebase client initialisation. Connects to the Emulator Suite when configured (or when served from
 * localhost with VA_USE_EMULATORS=auto) and enables App Check in production.
 */
import { VA_CONFIG } from './config.js';
import {
  initializeApp, getAuth, connectAuthEmulator, getFirestore, connectFirestoreEmulator,
  getFunctions, connectFunctionsEmulator, getStorage, connectStorageEmulator,
  initializeAppCheck, ReCaptchaEnterpriseProvider,
} from '../../vendor/firebase.js';

const host = window.location.hostname;
const isLocalHost = host === 'localhost' || host === '127.0.0.1';
export const usingEmulators = VA_CONFIG.useEmulators === 'true' || (VA_CONFIG.useEmulators === 'auto' && isLocalHost);

export const app = initializeApp(VA_CONFIG.firebase);

if (!usingEmulators && VA_CONFIG.appCheckSiteKey) {
  initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(VA_CONFIG.appCheckSiteKey),
    isTokenAutoRefreshEnabled: true,
  });
}

export const auth = getAuth(app);
export const db = getFirestore(app);
export const functions = getFunctions(app, VA_CONFIG.functionsRegion);
export const storage = getStorage(app);

if (usingEmulators) {
  const emuHost = isLocalHost ? host : host || '127.0.0.1';
  connectAuthEmulator(auth, `http://${emuHost}:9099`, { disableWarnings: true });
  connectFirestoreEmulator(db, emuHost, 8080);
  connectFunctionsEmulator(functions, emuHost, 5001);
  connectStorageEmulator(storage, emuHost, 9199);
}
