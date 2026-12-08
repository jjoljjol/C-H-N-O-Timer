/*
 * sw.js — 오프라인에서도 열리는 앱 셸 (C·H·N·O Timer)
 *
 * • 앱 셸(HTML/CSS/JS/아이콘)은 캐시 우선 → 비행기 모드·지하에서도 즉시 열린다.
 * • 음료 DB(JSON)는 네트워크 우선 → 새 데이터가 있으면 바로 반영하고, 실패하면 캐시 사용.
 * • 캐시 버전을 올리면 예전 캐시는 activate에서 지운다.
 */
const VERSION = 'chno-v4';
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './pages.css',
  './app.js',
  './js/caffeine.js',
  './about.html',
  './guide.html',
  './privacy.html',
  './terms.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/favicon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.endsWith('/data/caffeine_beverages_ko.json')) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put(request, copy));
          return response;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(VERSION).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match('./index.html'));
    })
  );
});
