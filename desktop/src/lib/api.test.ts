import { describe, expect, test } from 'bun:test';
import {
	DEFAULT_BASE,
	baseUrl,
	isAgentBase,
	loadRoots,
	parseRootLine,
	setBaseUrl,
	setRoots,
	wsUrl
} from './api.ts';
import { authFrame, closeFrame, decodeTerminalFrame, needsConfirm, openFrame, POWER_ARGV } from './frames.ts';
import { Sha256, sha256Hex } from './sha256.ts';

function stubStorage(): void {
	const values = new Map<string, string>();
	Object.defineProperty(globalThis, 'localStorage', {
		configurable: true,
		value: {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => { values.set(key, value); },
			removeItem: (key: string) => { values.delete(key); }
		}
	});
}

describe('desktop agent connection', () => {
	test('defaults to loopback agent and derives ws URLs', () => {
		expect(DEFAULT_BASE).toBe('http://127.0.0.1:4319');
		expect(wsUrl('/ws/metrics')).toBe('ws://127.0.0.1:4319/ws/metrics');
	});

	test('accepts Tailscale HTTPS MagicDNS on 443 or 8443 and loopback dev bases', () => {
		stubStorage();
		expect(isAgentBase('https://laptop.ts.net')).toBe(true);
		expect(isAgentBase('https://laptop.tail1234.ts.net')).toBe(true);
		expect(isAgentBase('https://laptop.tail1234.ts.net/')).toBe(true);
		expect(isAgentBase('https://laptop.tail1234.ts.net:443')).toBe(true);
		expect(isAgentBase('https://laptop.tail1234.ts.net:8443')).toBe(true);
		expect(isAgentBase('http://127.0.0.1:4319')).toBe(true);
		expect(isAgentBase('http://localhost:4319/')).toBe(true);
		expect(setBaseUrl('https://laptop.tail1234.ts.net')).toBe('https://laptop.tail1234.ts.net');
		expect(wsUrl('/ws/metrics')).toBe('wss://laptop.tail1234.ts.net/ws/metrics');
		expect(setBaseUrl('https://laptop.tail1234.ts.net:8443')).toBe('https://laptop.tail1234.ts.net:8443');
		expect(wsUrl('/ws/metrics')).toBe('wss://laptop.tail1234.ts.net:8443/ws/metrics');
		expect(setBaseUrl('http://localhost:4319')).toBe('http://localhost:4319');
		expect(wsUrl('/ws/metrics')).toBe('ws://localhost:4319/ws/metrics');
	});

	test('refuses arbitrary public hosts, disallowed ports, non-HTTPS tailnet hosts and tampered storage', () => {
		stubStorage();
		expect(isAgentBase('http://192.168.1.5:4319')).toBe(false);
		expect(isAgentBase('http://127.0.0.1:8080')).toBe(false);
		expect(isAgentBase('https://127.0.0.1:4319')).toBe(false);
		expect(isAgentBase('https://example.com')).toBe(false);
		expect(isAgentBase('https://example.com:8443')).toBe(false);
		expect(isAgentBase('https://ts.net')).toBe(false);
		expect(isAgentBase('https://laptop.tail1234.ts.net.evil.example:8443')).toBe(false);
		expect(isAgentBase('https://laptop.tail1234.ts.net:0')).toBe(false);
		expect(isAgentBase('https://laptop.tail1234.ts.net:1')).toBe(false);
		expect(isAgentBase('https://laptop.tail1234.ts.net:4319')).toBe(false);
		expect(isAgentBase('https://laptop.tail1234.ts.net:8444')).toBe(false);
		expect(isAgentBase('https://laptop.tail1234.ts.net:65535')).toBe(false);
		expect(isAgentBase('https://laptop.tail1234.ts.net:65536')).toBe(false);
		expect(isAgentBase('https://laptop.tail1234.ts.net:abc')).toBe(false);
		expect(isAgentBase('https://laptop.tail1234.ts.net:8443/status')).toBe(false);
		expect(isAgentBase('https://user@laptop.tail1234.ts.net:8443')).toBe(false);
		expect(isAgentBase('https://laptop.tail1234.ts.net:8443?x=1')).toBe(false);
		expect(isAgentBase('https://laptop.tail1234.ts.net:8443#frag')).toBe(false);
		expect(isAgentBase('wss://laptop.tail1234.ts.net:8443')).toBe(false);
		expect(setBaseUrl('https://example.com:8443')).toBe(DEFAULT_BASE);
		expect(setBaseUrl('https://laptop.tail1234.ts.net:8444')).toBe(DEFAULT_BASE);
		expect(setBaseUrl('http://192.168.1.5:4319')).toBe(DEFAULT_BASE);
		localStorage.setItem('laplink_base', 'https://evil.example:4319');
		expect(baseUrl()).toBe(DEFAULT_BASE);
		localStorage.setItem('laplink_base', 'https://laptop.tail1234.ts.net:8443');
		expect(baseUrl()).toBe('https://laptop.tail1234.ts.net:8443');
	});

	test('starts with no roots and stores writable flags', () => {
		stubStorage();
		expect(loadRoots()).toEqual([]);
		localStorage.setItem('laplink_roots', JSON.stringify(['laplink']));
		expect(loadRoots()).toEqual([]);
		const roots = [...parseRootLine('photos, docs', false), ...parseRootLine('downloads', true)];
		setRoots(roots);
		expect(loadRoots()).toEqual([
			{ id: 'photos', writable: false },
			{ id: 'docs', writable: false },
			{ id: 'downloads', writable: true }
		]);
	});

	test('dedupes root ids within and across read and write lists', () => {
		stubStorage();
		expect(parseRootLine('photos, photos, docs', false)).toEqual([
			{ id: 'photos', writable: false },
			{ id: 'docs', writable: false }
		]);
		const merged = [
			...parseRootLine('photos, downloads, photos', false),
			...parseRootLine('downloads, downloads', true)
		];
		setRoots(merged);
		expect(loadRoots()).toEqual([
			{ id: 'photos', writable: false },
			{ id: 'downloads', writable: true }
		]);
		localStorage.setItem('laplink_roots', JSON.stringify([
			{ id: 'photos', writable: false },
			{ id: 'photos', writable: false },
			{ id: 'downloads', writable: false },
			{ id: 'downloads', writable: true }
		]));
		expect(loadRoots()).toEqual([
			{ id: 'photos', writable: false },
			{ id: 'downloads', writable: true }
		]);
	});

	test('streaming SHA-256 matches WebCrypto', async () => {
		const data = new Uint8Array(200_003);
		for (let i = 0; i < data.length; i++) data[i] = (i * 31 + 7) % 251;
		const hasher = new Sha256();
		for (let i = 0; i < data.length; i += 4096) hasher.update(data.subarray(i, i + 4096));
		const expected = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data as BufferSource))]
			.map((b) => b.toString(16).padStart(2, '0')).join('');
		expect(hasher.digestHex()).toBe(expected);
		expect(sha256Hex(new TextEncoder().encode('abc')))
			.toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
	});

	test('terminal frames encode and decode', () => {
		expect(JSON.parse(authFrame('tok'))).toEqual({ type: 'auth', token: 'tok' });
		expect(JSON.parse(openFrame(80, 24))).toEqual({ type: 'open', cols: 80, rows: 24 });
		expect(JSON.parse(closeFrame())).toEqual({ type: 'close' });
		expect(decodeTerminalFrame('{"type":"output","data":"hi"}')).toEqual({ type: 'output', data: 'hi' });
		expect(decodeTerminalFrame('not-json')).toBeNull();
	});

	test('power guard matches agent allowlist', () => {
		expect(needsConfirm('reboot')).toBe(true);
		expect(needsConfirm('shutdown')).toBe(true);
		expect(needsConfirm('lock')).toBe(false);
		expect(POWER_ARGV.lock).toEqual(['loginctl', 'lock-session']);
		expect(POWER_ARGV.shutdown).toEqual(['systemctl', 'poweroff']);
	});
});
