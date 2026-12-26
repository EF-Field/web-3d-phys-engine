// Keeps the HGRP asset set in Cache Storage. Every file under the asset prefix is named by its
// content hash, so a cached response stays valid forever: cache-first, never revalidated. The
// HTTP cache would do the same until it evicts a large file under pressure; this store is kept
// until the page says a file is gone (a `retain` message listing the manifest's files).
const CACHE = 'hgrp-assets';
// The directory the asset manifest lives in, passed at registration (src/app/assetCache.ts)
const prefix = new URL(self.location.href).searchParams.get('assets');

// A host may answer for a file it does not have with a page of its own, status 200 (a deployment
// still spreading over the edge does): no file of the set is HTML, and such an answer kept under
// the file's name would never leave
const isFile = (response) =>
  response.ok && !(response.headers.get('Content-Type') ?? '').startsWith('text/html');

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (!prefix || request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(prefix)) return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(request);
      if (hit && isFile(hit)) return hit;
      // Past the HTTP cache: this store is the one copy, pruned by the manifest; an HTTP-cache
      // copy would double the disk use and outlive every prune (the page cannot evict it)
      const response = await fetch(request, { cache: 'no-store' });
      // Stored from a clone while the original streams to the page, so download progress
      // still counts bytes as they arrive
      if (isFile(response)) event.waitUntil(cache.put(request, response.clone()));
      return response;
    }),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'retain') return;
  const keep = new Set(event.data.urls);
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      for (const request of await cache.keys()) {
        if (!keep.has(request.url)) await cache.delete(request);
      }
    }),
  );
});
