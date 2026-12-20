// Network first, so updates arrive immediately; cached copy only when offline.
const CACHE = 'pos-0.7.23';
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
  e.waitUntil(self.registration.showNotification(m.title || "GAE check-in", {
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
