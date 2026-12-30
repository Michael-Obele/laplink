import { describe, expect, test } from 'bun:test';
import type { Sample } from './types.ts';
import {
	CACHE_LIMIT, cacheFromRing, emptyCache, formatAge, learnOffset,
	mergeSamples, sampleAge, series
} from './sample-store.ts';

function sample(seq: number, boot = 'boot-a', ts = 1000 + seq * 1000, cpu: number | null = seq): Sample {
	return {
		v: 1, seq, boot, ts, tick_seconds: 1,
		battery: { percent: 50, state: 'discharging', plugged: false, seconds_to_empty: 3600, seconds_to_full: null, health_percent: null, cycles: null, reasons: {} },
		cpu: { percent: cpu, per_core: [cpu], user_percent: cpu, system_percent: 0, reasons: {} },
		load: { one: 1, five: 1, fifteen: 1, running: 1, total: 100 },
		memory: { total_bytes: 1000, available_bytes: 500, used_percent: 50, swap_total_bytes: 0, swap_free_bytes: 0 },
		disks: [], disk_io: [], network: [], default_route: null, gateway_ms: null, gateway_reason: 'warming_up',
		processes: { top_cpu: [], top_memory: [], age_seconds: 0, reason: null },
		temperatures: [], temperatures_reason: 'no_thermal_zones',
		uptime_seconds: 10, uptime_reason: null,
		agent: { version: '0.1.0', uptime_seconds: 10 },
		ages: {}
	};
}

describe('sample cache merge', () => {
	test('keeps samples in order and drops duplicates', () => {
		const first = mergeSamples(emptyCache(), [sample(1), sample(2), sample(2), sample(3)]);
		expect(first.samples.map((s) => s.seq)).toEqual([1, 2, 3]);
		expect(first.lastSeq).toBe(3);
		const second = mergeSamples(first, [sample(3), sample(4)]);
		expect(second.samples.map((s) => s.seq)).toEqual([1, 2, 3, 4]);
	});

	test('caps the cache at 300 display samples', () => {
		const many = Array.from({ length: 350 }, (_, i) => sample(i + 1));
		const merged = cacheFromRing(many);
		expect(merged.samples.length).toBe(CACHE_LIMIT);
		expect(merged.samples[0]?.seq).toBe(51);
		expect(merged.samples.at(-1)?.seq).toBe(350);
	});

	test('a boot change resets sequence continuity', () => {
		const before = cacheFromRing([sample(1, 'boot-a'), sample(2, 'boot-a')]);
		const after = mergeSamples(before, [sample(1, 'boot-b'), sample(2, 'boot-b')]);
		expect(after.samples.map((s) => s.seq)).toEqual([1, 2]);
		expect(after.boot).toBe('boot-b');
	});
});

describe('sample helpers', () => {
	test('series drops null values', () => {
		const values = series([sample(1, 'b', 1000, null), sample(2, 'b', 2000, 20)], (s) => s.cpu.percent);
		expect(values).toEqual([20]);
	});

	test('clock offset and age use the agent timestamp', () => {
		const s = sample(1, 'b', 10_000);
		const offset = learnOffset(s, 9_500);
		expect(offset).toBe(500);
		expect(sampleAge(s, 12_000, offset)).toBe(3);
	});

	test('age text names the unit', () => {
		expect(formatAge(0)).toBe('just now');
		expect(formatAge(5)).toBe('5s ago');
		expect(formatAge(125)).toBe('2m 5s ago');
		expect(formatAge(3700)).toBe('1h 1m ago');
	});
});