const CACHE = 'laplink-shell-v2';
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icon.svg'];

// Mirrors shouldCache() in src/lib/sw-cache.ts (unit-tested there). Service
// workers cannot import the TypeScript module, so keep the logic in sync:
// cache-first runtime caching ONLY for same-origin GET /_app/immutable/*.
function shouldCache(request, origin) {
	if (request.method.toUpperCase() !== 'GET') return false;
	let url;
	try {
		url = new URL(request.url);
	} catch {
		return false;
	}
	if (url.origin !== origin) return false;
	return url.pathname.startsWith('/_app/immutable/');
}

self.addEventListener('install', (event) => {
	event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim())
	);
});

self.addEventListener('fetch', (event) => {
	const request = event.request;
	// Navigations: network first, cached shell when offline (the offline
	// snapshot itself comes from IndexedDB, not from HTTP).
	if (request.mode === 'navigate') {
		event.respondWith(
			fetch(request).catch(() => caches.match('/index.html').then((cached) => cached ?? Response.error()))
		);
		return;
	}
	// Immutable build assets: cache-first at runtime (hashed URLs, so a cached
	// entry can never be stale). API calls, uploads and WebSockets are never
	// intercepted or cached.
	if (shouldCache(request, self.location.origin)) {
		event.respondWith(
			caches.open(CACHE).then(async (cache) => {
				const hit = await cache.match(request);
				if (hit) return hit;
				const response = await fetch(request);
				if (response && response.status === 200) {
					await cache.put(request, response.clone());
				}
				return response;
			})
		);
	}
});