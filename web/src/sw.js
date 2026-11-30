// App-shell cache so KhetVaani opens — scheme and eligibility data included —
// with no network. Stale-while-revalidate: the cached copy is served at once
// and refreshed in the background, so a new deploy shows on the next open.
// Speech (/api/*) always goes to the network; it can't work offline.
const CACHE = "khetvaani-v3"; // bump on every deploy that changes shell files
const SHELL = [
  "./", "./index.html", "./manifest.json",
  "./js/app.js", "./js/voice.js", "./js/i18n.js", "./js/landParser.js",
  "./js/eligibilityEngine.js", "./js/fertiliserCalculator.js", "./js/validators.js", "./js/weatherAdvice.js",
  "./rules/keywords.json", "./rules/crops.json", "./rules/eligibility.json",
  "./rules/fertiliser_prices.json", "./rules/forms.json",
  "./assets/logo.webp", "./assets/logo-icon.webp", "./assets/favicon.png",
  "./assets/icon-192.png", "./assets/icon-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.includes("/api/") || url.pathname.endsWith("/healthz")) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(e.request, { ignoreSearch: true });
      const fresh = fetch(e.request)
        .then((res) => { if (res.ok) cache.put(e.request, res.clone()); return res; })
        .catch(() => cached || Response.error());
      return cached || fresh;
    })
  );
});
