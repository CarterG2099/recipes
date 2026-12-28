/* Service worker for Mom's Kitchen.
 * Network-first for same-origin GETs (so deploys show up immediately when online)
 * with a cache fallback so the app shell still opens offline. Supabase requests
 * and non-GETs pass straight through — never cached. Two outside files the
 * pages need are kept the same way: supabase-js, and Plates' measures.js, which
 * the shopping list counts packages with.
 *
 * Every fetch here asks the server whether the file changed ('no-cache') rather
 * than taking the browser's saved copy. GitHub Pages lets browsers reuse files
 * for 10 minutes, so right after a deploy a page could get a new browse.js with
 * an old cooking.js, and a missing import blanks the whole page. Unchanged files
 * cost a 304. */
const CACHE = 'moms-kitchen-v90';
const FRESH = { cache: 'no-cache' };
const SHELL = [
  '/', '/index.html', '/recipe.html', '/edit.html', '/bulk.html', '/prices.html', '/list.html', '/cookbooks.html', '/admin.html', '/notes.html', '/manifest.json',
  '/css/tokens.css', '/css/base.css', '/css/components.css', '/css/pages.css',
  '/js/app.js', '/js/store.js', '/js/supabase.js', '/js/cooking.js', '/js/nutrition.js',
  '/js/access.js', '/js/importing.js', '/js/reading.js', '/js/camera.js', '/js/bulk.js', '/js/plants.js', '/js/tag-sheet.js', '/js/prices.js', '/js/costs.js', '/js/cookbooks.js', '/js/ingredients.js', '/js/heading.js', '/js/plates-cook.js', '/js/offline.js', '/js/recent.js', '/js/shopping.js', '/js/notes.js',
  '/js/pages/browse.js', '/js/pages/recipe.js', '/js/pages/edit.js', '/js/pages/bulk.js', '/js/pages/prices.js', '/js/pages/list.js', '/js/pages/cookbooks.js', '/js/pages/admin.js', '/js/pages/notes.js',
  '/js/vendor/alpine.esm.js', '/js/vendor/Sortable.min.js',
  '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, FRESH)))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // Only handle our own static GETs and the outside files kept; let Supabase
  // (auth/db/storage/functions) and any non-GET request go straight to the network untouched.
  if (e.request.method !== 'GET') return;
  if (url.origin !== self.location.origin) {
    if (KEPT.some((start) => url.href.startsWith(start))) e.respondWith(kept(e.request));
    return;
  }

  if (e.request.mode === 'navigate') { e.respondWith(openPage(e)); return; }
  // A page that opened from the cache gets its code from the cache too, so it
  // never pairs with a newer deploy's modules.
  e.respondWith(fromCache.has(e.clientId) ? cacheFirst(e.request) : fresh(e.request));
});

const KEPT = ['https://plates.cartergividen.com/js/measures.js', 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@'];

/** An outside file: fresh when online, else the copy kept, else failed (never our home page). */
function kept(request) {
  return fetchAndSave(request).catch(() => caches.match(request).then((r) => r || Response.error()));
}

/** How long a page load waits on the network before opening from the cache. */
const NETWORK_WAIT_MS = 3000;

/** The pages (by client id) that opened from the cache. */
const fromCache = new Set();

function fetchAndSave(request) {
  return fetch(request, FRESH).then((res) => {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(request, copy));
    return res;
  });
}

function fresh(request) {
  return fetchAndSave(request).catch(() => caches.match(request).then((r) => r || caches.match('/index.html')));
}

async function cacheFirst(request) {
  return (await caches.match(request)) || fresh(request);
}

// On a weak signal a page waits a few seconds for the network, then opens from
// the cache rather than leaving a blank screen; the late copy is still saved.
async function openPage(e) {
  const network = fetchAndSave(e.request);
  network.catch(() => {});
  const slow = new Promise((resolve) => setTimeout(() => resolve('slow'), NETWORK_WAIT_MS));
  try {
    const first = await Promise.race([network, slow]);
    if (first !== 'slow') return first;
  } catch (_) { /* offline: the cache below */ }
  // recipe.html?id=38 is the same page as the saved recipe.html; the id is read by the page.
  const cached = (await caches.match(e.request, { ignoreSearch: true })) || (await caches.match('/index.html'));
  if (cached) {
    if (e.resultingClientId) fromCache.add(e.resultingClientId);
    return cached;
  }
  return network.catch(() => Response.error());
}
