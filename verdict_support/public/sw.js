/* Verdict app-shell service worker (plain JS, no dependencies).
 * Shell: network-first navigation with a cached /index.html fallback.
 * Assets: hashed Vite output, cache-first.
 * APIs: mutations, auth, tests, admin and guest are network-only; other GETs
 * are network-first with a short cache fallback for read-only metadata. */
const CACHE_VERSION = 'v1';
const SHELL_CACHE = `verdict-shell-${CACHE_VERSION}`;
const RUNTIME_CACHE = `verdict-runtime-${CACHE_VERSION}`;
const SHELL_URLS = ['/', '/index.html'];
const NETWORK_ONLY_API = ['/api/auth/', '/api/tests/', '/api/admin/', '/api/guest/'];

const sameOrigin = url => url.origin === self.location.origin;
const isApi = url => sameOrigin(url) && url.pathname.startsWith('/api/');
const isNetworkOnlyApi = url => isApi(url) && NETWORK_ONLY_API.some(prefix => url.pathname.startsWith(prefix));

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    // `reload` bypasses the HTTP cache so a deploy cannot pin an old shell.
    for (const url of SHELL_URLS) {
      try { await cache.add(new Request(url, { cache: 'reload' })); } catch { /* retried on the next fetch */ }
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith('verdict-') && key !== SHELL_CACHE && key !== RUNTIME_CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function navigationResponse(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    // Never cache an error or a redirect to the login page as the shell.
    if (response.ok && !response.redirected) await cache.put('/index.html', response.clone());
    return response;
  } catch {
    const cached = await cache.match('/index.html');
    if (cached) return cached;
    throw new Error('offline and no cached shell');
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

async function networkFirst(request) {
  const cache = await caches.open(RUNTIME_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    return new Response(JSON.stringify({ error: 'offline' }), {
      status: 503, headers: { 'Content-Type': 'application/json' },
    });
  }
}

async function networkWithCacheFallback(request) {
  const cache = await caches.open(RUNTIME_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') await cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw new Error('offline and not cached');
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return; // mutations always hit the network, never the cache
  const url = new URL(request.url);
  if (isNetworkOnlyApi(url)) return; // auth, tests, admin, guest: never cached
  if (isApi(url)) { event.respondWith(networkFirst(request)); return; }
  if (request.mode === 'navigate') { event.respondWith(navigationResponse(request)); return; }
  if (sameOrigin(url) && url.pathname.startsWith('/assets/')) { event.respondWith(cacheFirst(request)); return; }
  event.respondWith(networkWithCacheFallback(request));
});

function broadcastFlush() {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
    for (const client of clients) client.postMessage({ type: 'verdict-outbox-flush' });
  });
}

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'flush-outbox') event.waitUntil(broadcastFlush());
});

self.addEventListener('sync', event => {
  if (event.tag === 'verdict-outbox') event.waitUntil(broadcastFlush());
});
