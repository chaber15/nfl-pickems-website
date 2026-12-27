// The production build injects SHELL and CACHE. Keep every API request on the network.
self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL.map((path) => new Request(path, { cache: path.startsWith("/assets/") ? "force-cache" : "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith("pickems-shell-") && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  const route = request.mode === "navigate" &&
    /^\/(?:leaderboard|history(?:\/[^/]+)?|stats(?:\/[^/]+)?|how-to-play|admin)?\/?$/.test(url.pathname);
  if (!route && !SHELL.includes(url.pathname)) return;
  event.respondWith((async () => {
    const response = await caches.match(route ? "/index.html" : url.pathname, { cacheName: CACHE })
      .catch(() => undefined);
    return response || fetch(request);
  })());
});
