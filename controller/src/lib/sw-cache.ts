// Pure cache-eligibility decision for the service worker fetch handler.
// static/sw.js mirrors this logic in plain JS (service workers cannot import
// TypeScript modules); keep the two in sync. Unit-tested here.
//
// Rule: cache-first runtime caching ONLY for same-origin GET requests under
// /_app/immutable/ (content-hashed build assets, safe to cache forever by
// URL). Everything else is network: API routes (/status, /files, /devices,
// /power, /speedtest, /audit), POST/PUT/DELETE, cross-origin, and navigations
// (handled separately in sw.js with a network-first + cached-index fallback).
// WebSocket traffic never reaches a fetch handler at all.

export interface SWRequestLike {
	url: string;
	method: string;
}

export function shouldCache(request: SWRequestLike, origin: string): boolean {
	if (request.method.toUpperCase() !== 'GET') return false;
	let url: URL;
	try {
		url = new URL(request.url);
	} catch {
		return false;
	}
	if (url.origin !== origin) return false;
	return url.pathname.startsWith('/_app/immutable/');
}