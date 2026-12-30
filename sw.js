const CACHE_PREFIX = "ja2en-speaking-app-shell-";
const CACHE = `${CACHE_PREFIX}3`;
const ROOT = self.registration.scope;
const entry = new URL("index.html", ROOT).href;
const shell = new Set([
  "index.html",
  "css/style.css",
  "js/app.js",
  "js/calendar.js",
  "js/speech.js",
  "js/storage.js",
  "js/review.js",
  "js/import-export.js",
  "data/cards.csv",
  "assets/flashcards.webp",
  "manifest.json",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/maskable-512.png",
  "icons/apple-touch-icon.png",
  "icons/ui.png",
  "icons/speech.png",
].map(path => new URL(path, ROOT).href));

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll([...shell].map(url => new Request(url, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  url.search = "";
  url.hash = "";
  const key = event.request.mode === "navigate" && url.href === ROOT ? entry : url.href;
  if (!shell.has(key)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    return await cache.match(key) ?? fetch(event.request);
  })());
});
