/**
 * Krikbuzz Live service worker (PWA bonus): makes the app open without a network.
 *
 * - Install: cache the app shell: index.html, the manifest, the icons, and the
 *   hashed JS/CSS files that index.html references (read from the HTML itself,
 *   so the cache always matches the deployed build).
 * - Page navigations: network first (always the newest deploy when online),
 *   cached index.html when offline.
 * - Same-origin static files (/assets, /icons): cache first, filled as used.
 * - API and WebSocket traffic is NOT touched: live data is never served stale
 *   by the worker. The offline scorecard comes from the copy the page itself
 *   saves in localStorage (see client/src/lib/offline.ts), shown with its time.
 */
const CACHE = 'krikbuzz-shell-v2';
// Module scripts are requested with an Origin header; a cached response that says
// 'Vary: Origin' would then never match. These are our own immutable files, so ignore Vary.
const MATCH = { ignoreVary: true };
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(SHELL);
      // Also cache the build's hashed assets listed in index.html.
      const html = await (await fetch('/index.html', { cache: 'no-store' })).text();
      const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
      await cache.addAll(assets);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // API, WebSocket, fonts: network only

  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(req);
          const cache = await caches.open(CACHE);
          cache.put('/index.html', fresh.clone());
          return fresh;
        } catch {
          return (await caches.match('/index.html', MATCH)) ?? Response.error();
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/') || url.pathname === '/manifest.webmanifest') {
    event.respondWith(
      (async () => {
        const hit = await caches.match(req, MATCH);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) (await caches.open(CACHE)).put(req, res.clone());
        return res;
      })(),
    );
  }
});
