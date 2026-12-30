import { describe, expect, test } from 'bun:test';
import { Sha256, sha256Hex } from './sha256.ts';

const enc = (s: string) => new TextEncoder().encode(s);

describe('incremental SHA-256', () => {
	test('known vectors', () => {
		expect(sha256Hex(enc(''))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
		expect(sha256Hex(enc('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
		// 56-byte FIPS vector: padding spills into a second block.
		expect(sha256Hex(enc('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')))
			.toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
		expect(sha256Hex(enc('The quick brownfox jumps over the lazy dog'.replace('brownfox', 'brown fox'))))
			.toBe('d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592');
	});

	test('split updates at every boundary match one-shot', () => {
		const data = enc('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq');
		for (const step of [1, 3, 7, 55, 56, 64]) {
			const hasher = new Sha256();
			for (let i = 0; i < data.length; i += step) hasher.update(data.subarray(i, i + step));
			expect(hasher.digestHex()).toBe(sha256Hex(data));
		}
	});

	test('digestHex is non-destructive and update can continue', () => {
		const hasher = new Sha256();
		hasher.update(enc('abc'));
		expect(hasher.digestHex()).toBe(sha256Hex(enc('abc')));
		expect(hasher.digestHex()).toBe(sha256Hex(enc('abc')));
		hasher.update(enc('def'));
		expect(hasher.digestHex()).toBe(sha256Hex(enc('abcdef')));
	});

	test('matches WebCrypto on patterned data across chunk boundaries', async () => {
		const data = new Uint8Array(200_003);
		for (let i = 0; i < data.length; i++) data[i] = (i * 31 + 7) % 251;
		const hasher = new Sha256();
		for (let i = 0; i < data.length; i += 4096) hasher.update(data.subarray(i, i + 4096));
		const subtle = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data as BufferSource))]
			.map((b) => b.toString(16).padStart(2, '0')).join('');
		expect(hasher.digestHex()).toBe(subtle);
	});
});