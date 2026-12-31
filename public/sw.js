const SHELL_CACHE = 'rallye-shell-v6';
const STATIC_CACHE = 'rallye-static-v6';
const TILES_CACHE = 'rallye-tiles-v1';
const ACTIVE_CACHES = new Set([SHELL_CACHE, STATIC_CACHE, TILES_CACHE]);

const MAX_TILE_ENTRIES = 450;
const MAX_STATIC_ENTRIES = 120;
const NAV_NETWORK_TIMEOUT_MS = 3500;

const TILE_HOSTS = new Set([
  'a.tile.opentopomap.org',
  'b.tile.opentopomap.org',
  'c.tile.opentopomap.org',
  'tile.openstreetmap.org',
  'tiles.opensnowmap.org',
]);

const PRECACHE_SHELL_URLS = ['/', '/lobby', '/scan', '/manifest.webmanifest'];
const PRECACHE_STATIC_URLS = [
  '/icon-player.png',
  '/leaflet/marker-icon.png',
  '/leaflet/marker-icon-2x.png',
  '/leaflet/marker-shadow.png',
];

function isStaticAssetPath(pathname) {
  if (pathname === '/sw.js') return false;
  return (
    pathname.startsWith('/_next/static/') ||
    pathname.startsWith('/leaflet/') ||
    pathname === '/icon-player.png' ||
    pathname === '/icon-admin.png' ||
    pathname === '/favicon.ico' ||
    /\.(?:woff2|woff|png|webp|svg|ico|css|js)$/i.test(pathname)
  );
}

async function trimCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length <= maxEntries) return;
    const toDelete = keys.slice(0, keys.length - maxEntries);
    await Promise.all(toDelete.map((req) => cache.delete(req)));
  } catch {
    // Ignorer les erreurs de quota / stockage
  }
}

async function fetchWithTimeout(request, timeoutMs) {
  if (typeof AbortController === 'undefined') {
    return fetch(request);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([
      caches
        .open(SHELL_CACHE)
        .then((cache) => cache.addAll(PRECACHE_SHELL_URLS))
        .catch(() => undefined),
      caches
        .open(STATIC_CACHE)
        .then((cache) => cache.addAll(PRECACHE_STATIC_URLS))
        .catch(() => undefined),
    ]).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('rallye-') && !ACTIVE_CACHES.has(key))
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // 1. Tuiles cartographiques (OpenTopoMap / OSM / OpenSnowMap) : Cache-First avec plafond LRU
  // Évite de retélécharger les pistes de San Sicario sur réseau montagne et permet la carte hors-ligne
  if (TILE_HOSTS.has(url.hostname)) {
    event.respondWith(
      caches.open(TILES_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;

        try {
          const networkResponse = await fetch(request);
          if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
            cache.put(request, networkResponse.clone()).catch(() => undefined);
            event.waitUntil(trimCache(TILES_CACHE, MAX_TILE_ENTRIES));
          }
          return networkResponse;
        } catch {
          return new Response('', { status: 504, statusText: 'Tile Offline' });
        }
      })
    );
    return;
  }

  // Ignorer les autres domaines externes (ex. Supabase)
  if (url.origin !== self.location.origin) return;

  // Ne jamais mettre en cache les routes API, l'espace admin, le HMR ni les payloads RSC
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname === '/admin' ||
    url.pathname.startsWith('/admin/') ||
    url.pathname.startsWith('/_next/webpack-hmr') ||
    url.searchParams.has('_rsc') ||
    request.headers.get('RSC') === '1'
  ) {
    return;
  }

  // 2. Assets statiques & chunks Next.js hashés (/_next/static/*, icônes, polices) : Cache-First
  if (isStaticAssetPath(url.pathname)) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;

        const networkResponse = await fetch(request);
        if (networkResponse && networkResponse.ok && networkResponse.status === 200) {
          cache.put(request, networkResponse.clone()).catch(() => undefined);
          event.waitUntil(trimCache(STATIC_CACHE, MAX_STATIC_ENTRIES));
        }
        return networkResponse;
      })
    );
    return;
  }

  // 3. Navigations HTML (/, /lobby, /scan) & manifest : Network-First avec timeout court (3.5 s)
  // Si la 3G/4G montagne fige, on bascule rapidement sur le shell en cache sans bloquer l'utilisateur
  event.respondWith(
    fetchWithTimeout(request, NAV_NETWORK_TIMEOUT_MS)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.ok && networkResponse.status === 200) {
          const copy = networkResponse.clone();
          caches
            .open(SHELL_CACHE)
            .then((cache) => cache.put(request, copy))
            .catch(() => undefined);
        }
        return networkResponse;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;

        if (request.mode === 'navigate') {
          if (url.pathname === '/scan') {
            const scanShell = await caches.match('/scan');
            if (scanShell) return scanShell;
          }
          if (url.pathname === '/lobby') {
            const lobbyShell = await caches.match('/lobby');
            if (lobbyShell) return lobbyShell;
          }
          const homeShell = await caches.match('/');
          if (homeShell) return homeShell;
        }

        return Response.error();
      })
  );
});
