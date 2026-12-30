/* ==========================================================================
   Waypoint Maps â€” service worker (PWA)
   Caches the app shell for fast launches and offline access. Live data
   (Firebase, map tiles, /api requests, geolocation) always goes to the network.
   ========================================================================== */

'use strict';

const CACHE_PREFIX = 'waypoint-pwa-';
const CACHE_VERSION = 'v41';
const STATIC_CACHE = `${CACHE_PREFIX}${CACHE_VERSION}-static`;
const PAGE_CACHE = `${CACHE_PREFIX}${CACHE_VERSION}-pages`;
const OFFLINE_URL = new URL('./pages/offline.html', self.registration.scope).href;

const PRECACHE_URLS = [
  './',
  './index.html',
  './pages/login.html',
  './pages/signup.html',
  './pages/admin.html',
  './pages/offline.html',
  './manifest.webmanifest',
  './assets/css/styles.css?v=41',
  './assets/css/auth.css?v=41',
  './assets/css/admin.css?v=41',
  './assets/images/landing_page_bg.png',
  './assets/js/firebase-config.js',
  './assets/js/backend.js?v=41',
  './assets/js/auth.js?v=41',
  './assets/js/admin.js?v=41',
  './assets/js/app.js?v=41',
  './assets/js/tracking.js?v=41',
  './assets/js/pwa.js',
  './assets/vendor/leaflet/leaflet.css',
  './assets/vendor/leaflet/leaflet.js',
  './assets/vendor/leaflet/images/layers.png',
  './assets/vendor/leaflet/images/layers-2x.png',
  './assets/vendor/leaflet/images/marker-icon.png',
  './assets/vendor/leaflet/images/marker-icon-2x.png',
  './assets/vendor/leaflet/images/marker-shadow.png',
  './assets/vendor/maplibre/maplibre-gl.css',
  './assets/vendor/maplibre/maplibre-gl.js',
  './assets/vendor/maplibre/leaflet-maplibre-gl.js',
  './favicon.ico',
  './assets/icons/favicon-16x16.png',
  './assets/icons/favicon-32x32.png',
  './assets/icons/favicon-48x48.png',
  './assets/icons/icon.svg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-192.png',
  './assets/icons/icon-maskable-512.png',
  './assets/icons/apple-touch-icon.png',
  './assets/icons/passenger-location.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then((cache) => Promise.allSettled(
        PRECACHE_URLS.map((url) => cache.add(new Request(url, { cache: 'reload' })))
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== STATIC_CACHE && key !== PAGE_CACHE)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

function normalizePagePath(pathname) {
  if (pathname === '/' || pathname === '') return '/index.html';
  if (pathname === '/login') return './pages/login.html';
  if (pathname === '/signup') return './pages/signup.html';
  if (pathname === '/admin') return './pages/admin.html';
  return pathname;
}

async function networkFirstPage(request) {
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      const copy = response.clone();
      caches.open(PAGE_CACHE)
        .then((cache) => cache.put(request, copy))
        .catch(() => {});
    }
    return response;
  } catch (error) {
    const pageCache = await caches.open(PAGE_CACHE);
    const cachedPage = await pageCache.match(request, { ignoreSearch: true });
    if (cachedPage) return cachedPage;

    const staticCache = await caches.open(STATIC_CACHE);
    const staticMatch = await staticCache.match(request, { ignoreSearch: true });
    if (staticMatch) return staticMatch;

    const url = new URL(request.url);
    const normalized = new URL(normalizePagePath(url.pathname), url.origin).href;
    const normalizedMatch = await staticCache.match(normalized);
    if (normalizedMatch) return normalizedMatch;

    const offline = await staticCache.match(OFFLINE_URL);
    if (offline) return offline;

    return new Response('You are offline.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
}

function staleWhileRevalidate(event) {
  const request = event.request;
  const network = fetch(request)
    .then((response) => {
      if (response && response.ok) {
        const copy = response.clone();
        caches.open(STATIC_CACHE)
          .then((cache) => cache.put(request, copy))
          .catch(() => {});
      }
      return response;
    })
    .catch(() => null);

  event.waitUntil(network.then(() => undefined).catch(() => undefined));

  event.respondWith((async () => {
    const cache = await caches.open(STATIC_CACHE);
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await network;
    if (response) return response;
    return new Response('Offline', {
      status: 503,
      statusText: 'Offline',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  })());
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/api/')) return;
  if (url.pathname.endsWith('/sw.js')) return;

  if (request.mode === 'navigate' || request.destination === 'document') {
    event.respondWith(networkFirstPage(request));
    return;
  }

  staleWhileRevalidate(event);
});
