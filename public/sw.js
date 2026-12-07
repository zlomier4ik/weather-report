// Сервис-воркер «Атмосферы»: приложение открывается без сети и показывает последний прогноз.
//  • страница — сначала из сети (обновления сайта приходят сразу), без сети — из кэша;
//  • скрипты/стили с хешем в имени, звуки, иконки и шрифты — из кэша, они не меняются;
//  • прогноз Open-Meteo — сначала из сети, без сети — последний сохранённый ответ.
const SHELL = 'atmosfera-shell-v1';
const DATA = 'atmosfera-data-v1';
const KEEP = [SHELL, DATA];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.addAll(['./', './manifest.webmanifest', './icons/icon-192.png', './icons/favicon.svg']))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !KEEP.includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function networkFirst(req, cacheName, fallbackUrl) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(fallbackUrl ?? req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(fallbackUrl ?? req);
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  // opaque-ответы шрифтов (status 0) тоже годятся для кэша
  if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (req.mode === 'navigate') {
    e.respondWith(networkFirst(req, SHELL, './'));
  } else if (url.hostname === 'api.open-meteo.com') {
    e.respondWith(networkFirst(req, DATA));
  } else if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(cacheFirst(req));
  } else if (url.origin === self.location.origin) {
    e.respondWith(cacheFirst(req));
  }
  // остальное (поиск городов) — напрямую в сеть
});
