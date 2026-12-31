// Offline cache. Bump VERSION whenever app files change so phones pick up the update.
// Cache-first: the app opens from the phone and uses no data. The browser only re-checks this
// small file (~1 KB); the full app (~180 KB with the font) is downloaded again only when VERSION changes.
const VERSION = 'lrj-5.6.1';
// './' is index.html. Cloudflare redirects /index.html to '/', and a redirected page cannot be opened from the cache.
const FILES = [
  './', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/db.js', 'js/util.js', 'js/seed.js', 'js/recommend.js', 'js/hevy.js', 'js/charts.js', 'js/muscles.js', 'js/search.js', 'js/overview.js', 'js/program.js', 'js/cloud.js', 'js/sync.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
  'fonts/inter-tight.woff2',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(VERSION)
      .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith(new URL('api/', self.registration.scope).pathname)) return; // login: always the network
  if (url.pathname.startsWith('/cdn-cgi/')) return; // Cloudflare's own pages, such as the answer of its login check
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then(hit => {
      if (hit) return hit;
      if (e.request.mode === 'navigate') return caches.match('./').then(r => r || fetch(e.request));
      return fetch(e.request);
    })
  );
});
