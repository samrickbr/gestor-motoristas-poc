const CACHE_NAME = 'ric-shell-v2';
const PRECACHE_URLS = __RIC_PRECACHE__;
const START_URL = '/';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('ric-shell-') && key !== CACHE_NAME).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'RIC_CHECK_PRECACHE') {
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE_NAME);
      const results = await Promise.all(PRECACHE_URLS.map(async (url) => ({ url, cached: Boolean(await cache.match(new URL(url, self.location.origin).href)) })));
      event.ports[0]?.postMessage({ type: 'RIC_PRECACHE_STATUS', ready: results.every((item) => item.cached), cacheName: CACHE_NAME, expected: PRECACHE_URLS, results });
    })());
  }
  if (event.data?.type === 'RIC_GET_DIAGNOSTICS') {
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE_NAME);
      const results = await Promise.all(PRECACHE_URLS.map(async (url) => ({ url, cached: Boolean(await cache.match(new URL(url, self.location.origin).href)) })));
      event.ports[0]?.postMessage({ type: 'RIC_OFFLINE_DIAGNOSTICS', cacheName: CACHE_NAME, expected: PRECACHE_URLS, results });
    })());
  }
  if (event.data?.type === 'RIC_SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) return response;
      } catch {
        // The cached application shell is the offline fallback.
      }
      const cache = await caches.open(CACHE_NAME);
      const exact = await cache.match(new URL(request.url).href, { ignoreSearch: true });
      if (exact) return exact;
      const start = await cache.match(new URL(START_URL, self.location.origin).href, { ignoreSearch: true });
      if (start) return start;
      const document = await cache.match(new URL('/index.html', self.location.origin).href);
      if (document) return document;
      return new Response('O RIC ainda não foi preparado para uso offline neste dispositivo.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    })());
    return;
  }
  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;
    try {
      return await fetch(request);
    } catch {
      return new Response('', { status: 503, statusText: 'Offline' });
    }
  })());
});
