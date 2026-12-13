// AliBaby: keeps a copy of the app so it opens without internet, and always fetches the newest version when online.
// Also shows nap and feed reminders sent by the reminder server (functions/).
// Bump the cache name on every release.
const C = 'alibaby-v10';
const FILES = ['./', 'index.html', 'app.js', 'predict.js', 'import.js', 'sync.js', 'chat.js', 'firebase-config.js', 'ste-logo.png', 'icon-192.png', 'icon.png', 'manifest.webmanifest'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(C).then((c) => c.addAll(FILES)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== C).map((x) => caches.delete(x)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return; // only this website's own files
  if (r.mode === 'navigate') { // pages: newest first, saved copy when offline
    e.respondWith(fetch(r).then((res) => { const cp = res.clone(); caches.open(C).then((c) => c.put(r, cp)); return res; })
      .catch(() => caches.match(r, { ignoreSearch: true }).then((m) => m || caches.match('./'))));
    return;
  }
  // scripts, pictures and other files: newest when online, saved copy when offline
  e.respondWith(fetch(r).then((res) => { if (res && res.ok) { const cp = res.clone(); caches.open(C).then((c) => c.put(r, cp)); } return res; })
    .catch(() => caches.match(r, { ignoreSearch: true })));
});

// Reminders: show what the server sent; tapping it opens AliBaby.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'AliBaby', {
    body: d.body || '', tag: d.tag || 'alibaby', icon: 'icon-192.png', badge: 'icon-192.png', renotify: true
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => c.url.includes('/alibaby'));
    return open ? open.focus() : self.clients.openWindow('./');
  }));
});
