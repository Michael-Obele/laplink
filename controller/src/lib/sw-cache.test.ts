import { describe, expect, test } from 'bun:test';
import { shouldCache } from './sw-cache.ts';

const ORIGIN = 'https://laptop.example';

describe('service worker shouldCache', () => {
	test('same-origin immutable GET is cache-eligible', () => {
		expect(shouldCache({ url: ORIGIN + '/_app/immutable/entry/start.A1b2.js', method: 'GET' }, ORIGIN)).toBe(true);
		expect(shouldCache({ url: ORIGIN + '/_app/immutable/assets/app.css', method: 'get' }, ORIGIN)).toBe(true);
	});

	test('API routes are never cached', () => {
		for (const path of ['/status', '/files?root_id=docs', '/devices', '/power/sleep', '/speedtest', '/audit/export', '/ws/metrics']) {
			expect(shouldCache({ url: ORIGIN + path, method: 'GET' }, ORIGIN)).toBe(false);
		}
	});

	test('non-GET is never cached, even for immutable paths', () => {
		expect(shouldCache({ url: ORIGIN + '/_app/immutable/entry/start.js', method: 'POST' }, ORIGIN)).toBe(false);
		expect(shouldCache({ url: ORIGIN + '/_app/immutable/entry/start.js', method: 'PUT' }, ORIGIN)).toBe(false);
	});

	test('cross-origin and malformed URLs are not cached', () => {
		expect(shouldCache({ url: 'https://evil.example/_app/immutable/x.js', method: 'GET' }, ORIGIN)).toBe(false);
		expect(shouldCache({ url: 'not a url', method: 'GET' }, ORIGIN)).toBe(false);
		expect(shouldCache({ url: '/_app/immutable/x.js', method: 'GET' }, ORIGIN)).toBe(false);
	});

	test('shell and page routes are not runtime-cached by this rule', () => {
		expect(shouldCache({ url: ORIGIN + '/index.html', method: 'GET' }, ORIGIN)).toBe(false);
		expect(shouldCache({ url: ORIGIN + '/pair', method: 'GET' }, ORIGIN)).toBe(false);
		expect(shouldCache({ url: ORIGIN + '/manifest.webmanifest', method: 'GET' }, ORIGIN)).toBe(false);
	});
});