import { afterEach, describe, expect, test } from 'bun:test';
import { commitTypedBase, currentBase, resolveBase, resolveBaseValue, saveBase, wsUrl } from './api.ts';

const ORIGIN = 'https://laptop.example';

function stubBrowser(saved: string | null, search = ''): Map<string, string> {
	const store = new Map<string, string>();
	if (saved !== null) store.set('laplink_base', saved);
	(globalThis as Record<string, unknown>).window = {
		location: { origin: ORIGIN, search }
	};
	(globalThis as Record<string, unknown>).localStorage = {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => { store.set(k, v); },
		removeItem: (k: string) => { store.delete(k); }
	};
	return store;
}

afterEach(() => {
	delete (globalThis as Record<string, unknown>).window;
	delete (globalThis as Record<string, unknown>).localStorage;
});

describe('base resolution (pure helper)', () => {
	test('saved empty or whitespace base means same-origin', () => {
		expect(resolveBaseValue('', null, ORIGIN)).toBe(ORIGIN);
		expect(resolveBaseValue('   ', null, ORIGIN)).toBe(ORIGIN);
		expect(resolveBaseValue(null, null, ORIGIN)).toBe(ORIGIN);
	});

	test('non-empty saved wins over ?base=, trailing slashes cleaned', () => {
		expect(resolveBaseValue('http://saved:4319/', 'http://url:1', ORIGIN)).toBe('http://saved:4319');
		expect(resolveBaseValue(null, 'http://url:1/', ORIGIN)).toBe('http://url:1');
		expect(resolveBaseValue('', 'http://url:1', ORIGIN)).toBe('http://url:1');
	});
});

describe('base resolution (stubbed window)', () => {
	test('resolveBase("") saved value maps to origin', () => {
		stubBrowser('');
		expect(resolveBase()).toBe(ORIGIN);
		expect(currentBase()).toBe(ORIGIN);
	});

	test('resolveBase with whitespace saved maps to origin', () => {
		stubBrowser('   ');
		expect(resolveBase()).toBe(ORIGIN);
	});

	test('wsUrl is absolute ws:// / wss://, never relative', () => {
		stubBrowser('');
		expect(wsUrl('/ws/metrics').startsWith('wss://')).toBe(true);
		expect(wsUrl('/ws/metrics')).toBe('wss://laptop.example/ws/metrics');
		stubBrowser('http://127.0.0.1:4319');
		expect(wsUrl('/ws/terminal')).toBe('ws://127.0.0.1:4319/ws/terminal');
	});

	test('?base= is used and persisted when nothing saved', () => {
		const store = stubBrowser(null, '?base=http://agent.local:4319/');
		expect(resolveBase()).toBe('http://agent.local:4319');
		expect(store.get('laplink_base')).toBe('http://agent.local:4319');
	});

	test('commitTypedBase trims, persists, and maps empty to origin', () => {
		const store = stubBrowser(null);
		expect(commitTypedBase(' http://typed:4319/ ')).toBe('http://typed:4319');
		expect(store.get('laplink_base')).toBe('http://typed:4319');
		expect(saveBase('http://x:1/')).toBe('http://x:1');
		expect(commitTypedBase('')).toBe(ORIGIN);
		expect(commitTypedBase('   ')).toBe(ORIGIN);
		expect(currentBase()).toBe(ORIGIN);
	});
});