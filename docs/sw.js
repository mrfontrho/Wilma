// Wilma service worker
//  - makes the board installable and lets it open offline (network-first app shell)
//  - receives push "tickles", fetches queued notifications from Wilma and shows them
//  - receives items shared from other apps ("Share to Wilma")
const CACHE = 'wilma-shell-v52';
// style.css / app.js are requested with ?v=<version> by index.html, so a new page never runs with old styles or code
const V = '52';
const SHELL = ['./', 'index.html', 'style.css?v=' + V, 'app.js?v=' + V, 'config.js?v=' + V, 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('wilma-shell-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);

  // Share target: another app shared text/links/images/PDFs with Wilma
  if (e.request.method === 'POST' && url.origin === self.location.origin && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      try {
        const form = await e.request.formData();
        const cache = await caches.open('wilma-share');
        const files = form.getAll('files').filter((f) => f && f.size);
        await Promise.all(files.slice(0, 4).map((f, i) => cache.put('shared/file-' + i,
          new Response(f, { headers: { 'Content-Type': f.type || 'application/octet-stream', 'X-Name': encodeURIComponent(f.name || 'shared') } }))));
        await cache.put('shared/meta', new Response(JSON.stringify({
          title: form.get('title') || '', text: form.get('text') || '', url: form.get('url') || '', files: Math.min(files.length, 4)
        })));
      } catch (err) { /* fall through to the app anyway */ }
      return Response.redirect('./?shared=1', 303);
    })());
    return;
  }

  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return; // API + fonts go straight to network
  // Network first, and past the browser's own cache (GitHub Pages lets it keep files for 10 minutes), so the
  // page, styles and code always come from the same version; the saved copy is only used offline.
  e.respondWith(
    fetch(e.request.mode === 'navigate' ? url.href : e.request, { cache: 'no-cache' })
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('index.html')))
  );
});

// ---------- Push ----------
async function pushConfig() {
  const res = await (await caches.open('wilma-push')).match('push-config');
  return res ? res.json() : null;
}

self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let messages = [];
    try {
      const cfg = await pushConfig();
      if (cfg && cfg.apiUrl && cfg.token) {
        const res = await fetch(cfg.apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'pushPending', token: cfg.token })
        });
        const data = await res.json();
        if (data.ok) messages = data.messages || [];
      }
    } catch (err) { /* offline or misconfigured: show a generic notice below */ }
    if (!messages.length) messages = [{ title: 'Wilma', body: 'You have an update. Tap to open.', url: './', tag: 'wilma' }];
    await Promise.all(messages.map((m) => self.registration.showNotification(m.title || 'Wilma', {
      body: m.body || '',
      tag: m.tag || undefined,
      renotify: !!m.tag,
      icon: 'icons/icon-192.png',
      badge: 'icons/favicon-32.png',
      data: { url: m.url || './' }
    })));
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  let target = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  if (!target.startsWith(self.registration.scope)) target = self.registration.scope;   // only ever open Wilma itself
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (w.url.startsWith(self.registration.scope)) { await w.focus(); return w.navigate(target); }
    }
    return self.clients.openWindow(target);
  })());
});
