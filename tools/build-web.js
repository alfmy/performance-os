// Builds the standalone app (player check-in + staff dashboard) into docs/ for GitHub Pages.
// The same HTML as the Apps Script pages, with google.script.run replaced by a
// cookie-free fetch to the Apps Script JSON API (doPost).
//
//   node tools/build-web.js <apps-script-exec-url> [outDir]
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), SRC = path.join(ROOT, 'src');
const API = process.argv[2];
const OUT = process.argv[3] || path.join(ROOT, 'docs');
if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(API || '')) { console.error('Usage: build-web.js <exec url>'); process.exit(1); }
const version = (fs.readFileSync(path.join(SRC, 'Db.js'), 'utf8').match(/APP_VERSION = '([^']+)'/) || [])[1];
const BRAND = require('./brand');
// Public Firebase web config (no secrets): lets players switch on push reminders.
const PUSH = (() => { try { const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'firebase.json'), 'utf8')); delete c._note; return c.vapidKey && fs.existsSync(path.join(OUT, 'push.js')) ? c : null; } catch (e) { return null; } })();
const read = f => fs.readFileSync(path.join(SRC, f), 'utf8');
fs.mkdirSync(OUT, { recursive: true });

const SHIM = `
window.POS_API = ${JSON.stringify(API)};
window.POS_PUSH = ${JSON.stringify(PUSH)};
window.google = { script: { run: (function mk(ok, fail) {
  return new Proxy({}, { get(_, fn) {
    if (fn === 'withSuccessHandler') return h => mk(h, fail);
    if (fn === 'withFailureHandler') return h => mk(ok, h);
    return (...args) => {
      // Phones (iPhones especially) can leave a request hanging when the signal drops or the app goes to the
      // background. Never wait forever: after 25 s it counts as no connection (a check-in is then kept on the
      // phone and sent later; the server ignores a second copy, so nothing is saved twice).
      const attempt = n => {
        const ac = window.AbortController ? new AbortController() : null, t = ac && setTimeout(() => ac.abort(), 25000);
        return fetch(window.POS_API, { method: 'POST', credentials: 'omit', redirect: 'follow', signal: ac ? ac.signal : undefined,
            headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ fn, args }) })
          .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
          .finally(() => clearTimeout(t))
          .catch(e => { if (n > 0 && e.name !== 'AbortError') return new Promise(res => setTimeout(res, 800)).then(() => attempt(n - 1)); throw e; });
      };
      // Reads retry once on network failure; submissions are idempotent server-side so a retry is safe too.
      attempt(1).then(r => r.ok ? ok && ok(r.v) : fail && fail(new Error(r.e)),
                      e => fail && fail(new Error(e && e.name === 'AbortError' ? 'No connection: this took too long. Check your signal and try again.' : 'No connection. Check your signal and try again.')));
    };
  } });
})() } };
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
`;

function head(title, short, mf) {
  return `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title}</title>
<meta name="theme-color" content="${BRAND.primary}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${short}">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="referrer" content="no-referrer">
<link rel="manifest" href="${mf}">
<link rel="icon" type="image/svg+xml" href="logo.svg">
<link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<script>${SHIM}</script>`;
}

// ---- Player page: token from ?p= (saved on the device so the home-screen icon keeps working)
const PLAYER_BOOT = `(function(){
  var q = new URLSearchParams(location.search).get('p'), t = q;
  try { if (q) localStorage.setItem('pos_p', q); else t = localStorage.getItem('pos_p'); } catch (e) {}
  if (q && history.replaceState) {} // keep ?p= in the URL so "Add to Home Screen" includes it
  return t ? { token: t, state: null } : { invalid: true };
})()`;
let player = read('Player.html')
  .replace(/<base target="_top">/, '')
  .replace("<?!= include_('Styles') ?>", read('Styles.html')).replace("<?!= include_('Brand') ?>", read('Brand.html'))
  .replace('<?!= boot ?>', PLAYER_BOOT)
  .replace('<head>', '<head>\n' + head(BRAND.short + ' check-in', BRAND.short + ' Check-in', 'manifest.webmanifest'))
  .replace('This link isn\\u2019t working', 'Open your personal link')
  .replace('Ask your staff for your personal check-in link.', 'Tap the check-in link your staff sent you. After that, this page remembers you.');
// ---- Staff page
let staff = read('Staff.html')
  .replace(/<base target="_top">/, '')
  .replace("<?!= include_('Styles') ?>", read('Styles.html')).replace("<?!= include_('Brand') ?>", read('Brand.html'))
  .replace("<?!= include_('Vendor') ?>", () => read('Vendor.html'))
  .replace("<?!= include_('StaffApp') ?>", read('StaffApp.html'))
  .replace('<?!= boot ?>', JSON.stringify({ version }))
  .replace('<head>', '<head>\n' + head(BRAND.club + ' ' + BRAND.app, BRAND.short + ' ' + BRAND.app, 'staff.webmanifest'));
for (const [n, h] of [['index.html', player], ['staff.html', staff]]) {
  if (/<\?/.test(h)) throw Error(n + ': unprocessed template tag');
  fs.writeFileSync(path.join(OUT, n), h);
}

const manifest = (name, short, start) => JSON.stringify({
  name, short_name: short, start_url: start, scope: './', display: 'standalone',
  background_color: BRAND.primary, theme_color: BRAND.primary,
  icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png' }, { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }]
}, null, 2);
// Player start_url omitted on purpose: browsers then use the URL the player installed from (with ?p=).
fs.writeFileSync(path.join(OUT, 'manifest.webmanifest'), manifest(BRAND.club + ' check-in', BRAND.short + ' Check-in', undefined));
fs.writeFileSync(path.join(OUT, 'staff.webmanifest'), manifest(BRAND.club + ' ' + BRAND.app, BRAND.short + ' ' + BRAND.app, 'staff.html'));

fs.writeFileSync(path.join(OUT, 'sw.js'), `// Network first, so updates arrive immediately; cached copy only when offline.
const CACHE = 'pos-${version}';
const SHELL = ['./', 'index.html', 'staff.html', 'icon-192.png', 'apple-touch-icon.png', 'logo.svg'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(CACHE).then(x => x.put(e.request, c)); return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true })));
});
// Reminders: the server sends data-only messages; show them the same way on every phone.
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (x) {}
  const m = d.data || d.notification || d;
  e.waitUntil(self.registration.showNotification(m.title || ${JSON.stringify(BRAND.short + ' check-in')}, {
    body: m.body || '', icon: 'icon-192.png', badge: 'favicon-32.png', tag: m.tag || 'pos', renotify: true, data: { url: m.url || './' }
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    const w = ws.find(x => x.url.indexOf(self.registration.scope) === 0 && x.url.indexOf('staff.html') < 0);
    if (!w) return clients.openWindow(url);
    w.postMessage({ type: 'reminder' }); // the open app shows its loading card and fetches the new screen
    return w.focus();
  }));
});
`);
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
fs.writeFileSync(path.join(OUT, '404.html'), '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><p style="font:16px system-ui;padding:40px;text-align:center">Page not found. Use the link your staff sent you.</p>');
console.log('Built', OUT, 'v' + version, '→ API', API);
