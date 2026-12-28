/* SwipeSort service worker. It exists for installability and one offline page.
 * It never stores a page or API response: only the offline page and the app icons are cached, so a
 * signed-in view, /api/*, /share/* and /t/* can never be served from here, and a deploy can never leave a
 * stale app behind (navigations always go to the network; /_next assets are content-hashed and
 * left to the browser). Bump VERSION to drop the cache. */
const VERSION = "v2";
const CACHE = "swipesort-static-" + VERSION;
const OFFLINE = "/offline.html";
const PRECACHE = [OFFLINE, "/icons/icon-192.png", "/icons/icon-512.png"];

/** Paths the worker must never answer from a cache. */
function isNeverCached(pathname) {
  return /^\/(api|share|t)(\/|$)/.test(pathname);
}

/** Only page navigations get the offline fallback. */
function shouldHandle(request, origin) {
  if (request.method !== "GET" || request.mode !== "navigate") return false;
  const url = new URL(request.url);
  return url.origin === origin && !isNeverCached(url.pathname);
}

if (typeof self !== "undefined" && typeof self.addEventListener === "function") {
  self.addEventListener("install", (event) => {
    event.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
  });
  self.addEventListener("activate", (event) => {
    event.waitUntil(
      caches
        .keys()
        .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
        .then(() => self.clients.claim()),
    );
  });
  self.addEventListener("fetch", (event) => {
    if (!shouldHandle(event.request, self.location.origin)) return;
    event.respondWith(fetch(event.request).catch(() => caches.match(OFFLINE).then((r) => r || Response.error())));
  });
}

if (typeof module !== "undefined") module.exports = { isNeverCached, shouldHandle, OFFLINE, PRECACHE };
