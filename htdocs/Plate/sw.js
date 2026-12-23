// Plate service worker v1.9
// Caches only the static app shell, network-first so updates always arrive when online.
// api/ requests are never handled here (network-only), and a response is never stored when it is
// the InfinityFree security-challenge page (it contains "aes.js") or HTML delivered in place of a
// script, stylesheet, wasm or JSON file.

const SW_VERSION = '2.5';
const CACHE_NAME = `plate-shell-v${SW_VERSION}`;

// Static shell pre-cached on install. Paths are relative to this file's folder.
const APP_SHELL = [
  './',
  './index.html',
  './compare.html',
  './debug.html',
  './diag.html',
  './restaurant.html',
  './app.css',
  './js/pwa.js',
  './js/theme.js',
  './js/upc.js',
  './js/scanner.js',
  './vendor/barcode-detector-ponyfill.iife.js',
  './js/units.js',
  './js/nutrients.js',
  './js/food.js',
  './js/nutrient-view.js',
  './js/log-core.js',
  './js/recipe-core.js',
  './js/goal-core.js',
  './js/sheet.js',
  './js/store.js',
  './js/sync.js',
  './js/shell.js',
  './js/lookup.js',
  './js/log.js',
  './js/summary.js',
  './js/goals.js',
  './js/recipes.js',
  './js/api.js',
  './js/app.js',
  './js/diag.js',
  './js/survey-list.js',
  './js/survey.js',
  './js/restaurant.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  '../media/suite-header.css',
  '../media/suite-footer.css',
  '../media/suite-profile.css',
  '../media/suite-profile.js',
  '../media/suite-dialog.css',
  '../media/suite-dialog.js'
];

// File extensions that must never be answered with HTML.
const NON_HTML_EXT = /\.(js|css|wasm|json|webmanifest|png|jpe?g|svg|ico)$/i;

// Decides whether a network response may be stored. Reads the body of HTML responses to spot the
// hosting challenge page, so it is async.
async function isCacheable(url, response) {
  if (!response || !response.ok || response.type === 'opaque') return false;
  const type = (response.headers.get('content-type') || '').toLowerCase();
  const isHtml = type.includes('text/html');
  // HTML in place of a non-HTML file means the host intercepted the request
  if (isHtml && NON_HTML_EXT.test(new URL(url).pathname)) return false;
  if (isHtml) {
    const text = await response.clone().text();
    if (text.includes('aes.js')) return false;
  }
  return true;
}

// Pre-cache the shell; a missing optional file never aborts the install.
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => Promise.allSettled(APP_SHELL.map(async path => {
        const url = new URL(path, self.location).href;
        const res = await fetch(url, { cache: 'no-cache' });
        if (await isCacheable(url, res)) await cache.put(url, res);
      })))
      .then(() => self.skipWaiting())
  );
});

// Delete caches left by older service worker versions, then take control of open pages.
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith('plate-shell-') && key !== CACHE_NAME)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;     // third-party APIs go straight to the network
  if (url.pathname.includes('/api/')) return;          // lookups are network-only
  if (url.pathname.includes('/cache/')) return;

  // Network-first: fresh copy when online, stored copy when offline
  event.respondWith(
    fetch(request, { cache: 'no-cache' })
      .then(async response => {
        if (await isCacheable(request.url, response)) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        const hit = await cache.match(request, { ignoreSearch: true });
        if (hit) return hit;
        if (request.mode === 'navigate') {
          const home = await cache.match(new URL('./index.html', self.location).href);
          if (home) return home;
        }
        return new Response('Lookup needs a connection', {
          status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      })
  );
});
