/* Service worker Kartu Kotoba versi GitHub Pages.
   App shell dan vocab.json disimpan di cache supaya aplikasi yang
   sudah terinstal tetap bisa dibuka dan dipakai tanpa koneksi.
   Progres tetap di localStorage dan tidak disentuh service worker. */

const CACHE = "kotoba-pwa-v12";
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css?v=8",
  "./app.js?v=11",
  "./bundle.js?v=10",
  "./vocab.json",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
  "./icon-maskable-512.png",
  "./icon.svg",
  "./icon-maskable.svg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.protocol !== "http:" && url.protocol !== "https:") return;

  // Navigasi: coba jaringan dulu supaya versi terbaru yang tampil,
  // jatuh ke salinan cache bila offline.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE);
        return (await cache.match("./index.html")) || Response.error();
      }),
    );
    return;
  }

  // Berkas aplikasi sendiri: sajikan dari cache sambil memperbarui
  // salinannya di latar belakang (stale-while-revalidate).
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const cached = await cache.match(request, { ignoreSearch: true });
        const network = fetch(request)
          .then((response) => {
            if (response.ok) void cache.put(request, response.clone());
            return response;
          })
          .catch(() => cached);
        return cached || network;
      }),
    );
    return;
  }

  // Hanya font Google Fonts yang di-cache lintas origin. API Supabase
  // dan permintaan lintas origin lain selalu langsung ke jaringan.
  if (
    url.hostname !== "fonts.googleapis.com" &&
    url.hostname !== "fonts.gstatic.com"
  ) {
    return;
  }
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok || response.type === "opaque") {
        void cache.put(request, response.clone());
      }
      return response;
    }),
  );
});
