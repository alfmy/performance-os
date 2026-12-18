// The only Firebase code the app uses: get (or drop) this phone's push token.
// Bundled into docs/push.js by build.js so the app loads nothing from other websites.
import { initializeApp } from 'firebase/app';
import { getMessaging, getToken, deleteToken, isSupported } from 'firebase/messaging';

let messaging = null;
async function m(cfg) {
  if (!messaging) messaging = getMessaging(initializeApp({
    apiKey: cfg.apiKey, authDomain: cfg.authDomain, projectId: cfg.projectId,
    storageBucket: cfg.storageBucket, messagingSenderId: cfg.messagingSenderId, appId: cfg.appId
  }));
  return messaging;
}
window.PosPush = {
  supported: () => isSupported(),
  token: async (cfg, reg) => getToken(await m(cfg), { vapidKey: cfg.vapidKey, serviceWorkerRegistration: reg }),
  remove: async cfg => deleteToken(await m(cfg))
};
