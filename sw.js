// Service worker: permite usar la webapp sin conexión.
// «dev» se sustituye por la versión publicada en el workflow de GitHub Pages:
// no hay que cambiar ninguna versión a mano.
const CACHE = 'fichaje-dev';
const ASSETS = [
  './',
  'index.html',
  'styles.css?v=dev',
  'merge.js?v=dev',
  'i18n.js?v=dev',
  'calc.js?v=dev',
  'store.js?v=dev',
  'app.js?v=dev',
  'sync.js?v=dev',
  'backup.js?v=dev',
  'manifest.webmanifest',
  'icons/icon-32.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'no-cache' })))));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const cached = async (request) => (await caches.match(request)) || caches.match(request, { ignoreSearch: true });

// Red primero (para recibir actualizaciones) y caché si no hay conexión o el servidor falla
async function respond(event) {
  const { request } = event;
  try {
    // no-cache: revalida con el servidor en vez de usar la caché HTTP del navegador
    const res = await fetch(request, { cache: 'no-cache' });
    if (res.ok) {
      const copy = res.clone();
      event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy)));
      return res;
    }
    // Una página de error no se guarda, y se prefiere la copia buena si la hay
    return (await cached(request)) || res;
  } catch {
    return (await cached(request)) || Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  // Solo los ficheros de la app: las llamadas a otros servidores (sincronización) no se cachean
  if (new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(respond(event));
});

// Al pulsar un aviso se vuelve a la app
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((list) => (list[0] ? list[0].focus() : self.clients.openWindow('./')))
  );
});
