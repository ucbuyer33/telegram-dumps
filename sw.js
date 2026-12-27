const CACHE_NAME = "tg-dumps-shell-v4";
const SHELL_ASSETS = ["./", "./index.html", "./worker.js", "./manifest.json", "./icon.svg", "./404.html"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE_NAME).then((c) => c.addAll(SHELL_ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.includes("/dumps/") || url.hostname === "api.github.com") {
    return;
  }
  e.respondWith(
    caches.match(e.request).then((cached) =>
      fetch(e.request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(e.request, copy));
          return res;
        })
        .catch(() => cached)
    )
  );
});
