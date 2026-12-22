// Shell-only service worker (milestone 41, PLAN.md "Local mode").
//
// It caches the app shell (built JS/CSS/fonts/icons) so an installed jota
// window opens instantly, and shows offline.html ("jota isn't running")
// instead of a browser error page when the local server is down. It never
// caches /api: the vault is only ever read from the running server, so
// there's no second copy of anything to go stale.

const CACHE = 'jota-shell-v2';
const PRECACHE = ['/offline.html', '/offline.js', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    // Always the live page when the server answers; the offline page when not.
    event.respondWith(fetch(request).catch(() => caches.match('/offline.html')));
    return;
  }

  if (url.pathname === '/offline.js') {
    event.respondWith(fetch(request).catch(() => caches.match(request)));
    return;
  }

  // Hashed build assets never change under the same name: cache first.
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/fonts/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(CACHE).then((cache) => cache.put(request, copy));
            }
            return response;
          }),
      ),
    );
  }
});
