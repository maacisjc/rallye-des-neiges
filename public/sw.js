const SHELL_CACHE = 'rallye-shell-v7';
const STATIC_CACHE = 'rallye-static-v7';
const TILES_CACHE = 'rallye-tiles-v2';
const ACTIVE_CACHES = new Set([SHELL_CACHE, STATIC_CACHE, TILES_CACHE]);

const MAX_TILE_ENTRIES = 450;
const MAX_STATIC_ENTRIES = 120;
const NAV_NETWORK_TIMEOUT_MS = 3500;
const TILE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 jours
const TILE_REFRESH_TIMEOUT_MS = 5000;
const TILE_CACHED_AT_HEADER = 'x-sw-cached-at';

// Tous ces hôtes renvoient Access-Control-Allow-Origin: * (requêtes CORS via crossOrigin="anonymous")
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
  '/cse-logo.webp',
  '/leaflet/marker-icon.png',
  '/leaflet/marker-icon-2x.png',
  '/leaflet/marker-shadow.png',
];

function isHashedNextAsset(pathname) {
  return pathname.startsWith('/_next/static/');
}

function isStaticAssetPath(pathname) {
  if (pathname === '/sw.js' || isHashedNextAsset(pathname)) return false;
  return (
    pathname.startsWith('/leaflet/') ||
    pathname === '/icon-player.png' ||
    pathname === '/icon-admin.png' ||
    pathname === '/cse-logo.webp' ||
    pathname === '/favicon.ico' ||
    /\.(?:woff2|woff|png|webp|svg|ico|css|js)$/i.test(pathname)
  );
}

function isCacheableResponse(response) {
  return Boolean(
    response &&
      response.type !== 'opaque' &&
      response.ok &&
      response.status === 200
  );
}

async function createTimestampedTileResponse(response) {
  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.set(TILE_CACHED_AT_HEADER, String(Date.now()));
  const body = await response.arrayBuffer();
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function isTileExpired(cachedResponse) {
  const rawTs = cachedResponse.headers.get(TILE_CACHED_AT_HEADER);
  if (!rawTs) return true;
  const cachedAt = Number(rawTs);
  if (!Number.isFinite(cachedAt)) return true;
  return Date.now() - cachedAt > TILE_TTL_MS;
}

async function precacheUrls(cacheName, urls) {
  const cache = await caches.open(cacheName);
  await Promise.allSettled(
    urls.map(async (url) => {
      const response = await fetch(url, { cache: 'reload' });
      if (isCacheableResponse(response)) {
        await cache.put(url, response);
      }
    })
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
    Promise.allSettled([
      precacheUrls(SHELL_CACHE, PRECACHE_SHELL_URLS),
      precacheUrls(STATIC_CACHE, PRECACHE_STATIC_URLS),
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

  // 1. Tuiles cartographiques (OpenTopoMap / OSM / OpenSnowMap) :
  // Cache-First avec TTL (7 j), jamais de réponses opaques ni d'erreurs HTTP, et fallback offline si expiré
  if (TILE_HOSTS.has(url.hostname)) {
    let resolveBg;
    const bgPromise = new Promise((resolve) => {
      resolveBg = resolve;
    });
    event.waitUntil(bgPromise);

    event.respondWith(
      caches
        .open(TILES_CACHE)
        .then(async (cache) => {
          const cached = await cache.match(request);
          if (cached && !isTileExpired(cached)) {
            resolveBg();
            return cached;
          }

          try {
            const networkResponse = cached
              ? await fetchWithTimeout(request, TILE_REFRESH_TIMEOUT_MS)
              : await fetch(request);

            if (isCacheableResponse(networkResponse)) {
              const copy = networkResponse.clone();
              createTimestampedTileResponse(copy)
                .then((stamped) => cache.put(request, stamped))
                .then(() => trimCache(TILES_CACHE, MAX_TILE_ENTRIES))
                .catch(() => undefined)
                .finally(resolveBg);
              return networkResponse;
            }

            resolveBg();
            return cached || networkResponse;
          } catch {
            resolveBg();
            if (cached) return cached;
            return new Response('', { status: 504, statusText: 'Tile Offline' });
          }
        })
        .catch(() => {
          resolveBg();
          return fetch(request).catch(
            () => new Response('', { status: 504, statusText: 'Tile Offline' })
          );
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

  // 2a. Chunks Next.js hashés (/_next/static/*) : Cache-First (immuables)
  if (isHashedNextAsset(url.pathname)) {
    let resolveBg;
    const bgPromise = new Promise((resolve) => {
      resolveBg = resolve;
    });
    event.waitUntil(bgPromise);

    event.respondWith(
      caches
        .open(STATIC_CACHE)
        .then(async (cache) => {
          const cached = await cache.match(request);
          if (cached) {
            resolveBg();
            return cached;
          }

          const networkResponse = await fetch(request);
          if (isCacheableResponse(networkResponse)) {
            const copy = networkResponse.clone();
            cache
              .put(request, copy)
              .then(() => trimCache(STATIC_CACHE, MAX_STATIC_ENTRIES))
              .catch(() => undefined)
              .finally(resolveBg);
          } else {
            resolveBg();
          }
          return networkResponse;
        })
        .catch(() => {
          resolveBg();
          return fetch(request).catch(() => Response.error());
        })
    );
    return;
  }

  // 2b. Assets statiques non hashés (/icon-*.png, /leaflet/*, /cse-logo.webp, etc.) : Stale-While-Revalidate
  if (isStaticAssetPath(url.pathname)) {
    let resolveBg;
    const bgPromise = new Promise((resolve) => {
      resolveBg = resolve;
    });
    event.waitUntil(bgPromise);

    event.respondWith(
      caches
        .open(STATIC_CACHE)
        .then(async (cache) => {
          const cached = await cache.match(request);
          const networkPromise = fetch(request)
            .then((networkResponse) => {
              if (isCacheableResponse(networkResponse)) {
                const copy = networkResponse.clone();
                cache
                  .put(request, copy)
                  .then(() => trimCache(STATIC_CACHE, MAX_STATIC_ENTRIES))
                  .catch(() => undefined)
                  .finally(resolveBg);
              } else {
                resolveBg();
              }
              return networkResponse;
            })
            .catch(() => {
              resolveBg();
              return undefined;
            });

          if (cached) {
            return cached;
          }
          const networkResponse = await networkPromise;
          return networkResponse || Response.error();
        })
        .catch(() => {
          resolveBg();
          return fetch(request).catch(() => Response.error());
        })
    );
    return;
  }

  // 3. Navigations HTML (/, /lobby, /scan) & manifest : Network-First avec timeout court (3.5 s)
  // Si la 3G/4G montagne fige, on bascule rapidement sur le shell en cache sans bloquer l'utilisateur
  let resolveNavBg;
  const navBgPromise = new Promise((resolve) => {
    resolveNavBg = resolve;
  });
  event.waitUntil(navBgPromise);

  event.respondWith(
    fetchWithTimeout(request, NAV_NETWORK_TIMEOUT_MS)
      .then((networkResponse) => {
        if (isCacheableResponse(networkResponse)) {
          const copy = networkResponse.clone();
          caches
            .open(SHELL_CACHE)
            .then((cache) => cache.put(request, copy))
            .catch(() => undefined)
            .finally(resolveNavBg);
        } else {
          resolveNavBg();
        }
        return networkResponse;
      })
      .catch(async () => {
        resolveNavBg();
        const cached = await caches.match(request);
        if (cached) return cached;

        if (request.mode === 'navigate') {
          const normalizedPath = url.pathname.replace(/\/+$/, '') || '/';
          if (normalizedPath === '/lobby') {
            const lobbyShell = await caches.match('/lobby');
            if (lobbyShell) return lobbyShell;
          }
          if (normalizedPath === '/scan') {
            const scanShell = await caches.match('/scan');
            if (scanShell) return scanShell;
          }
          const homeShell = await caches.match('/');
          if (homeShell) return homeShell;
        }

        return Response.error();
      })
  );
});
