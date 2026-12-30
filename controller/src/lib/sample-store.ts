import type { Sample } from './types.ts';

export const CACHE_LIMIT = 300;

export interface SampleCache {
	samples: Sample[];
	boot: string | null;
	lastSeq: number;
}

export function emptyCache(): SampleCache {
	return { samples: [], boot: null, lastSeq: 0 };
}

// A new boot id means the agent restarted. Sequence numbers start over, so
// continuity must reset instead of joining two unrelated streams.
export function mergeSamples(cache: SampleCache, incoming: Sample[]): SampleCache {
	let { boot, lastSeq } = cache;
	let samples = cache.samples;
	for (const sample of incoming) {
		if (boot !== null && sample.boot !== boot) {
			samples = [];
			lastSeq = 0;
		}
		boot = sample.boot;
		if (sample.seq <= lastSeq) continue;
		lastSeq = sample.seq;
		samples.push(sample);
		if (samples.length > CACHE_LIMIT) samples = samples.slice(samples.length - CACHE_LIMIT);
	}
	return { samples, boot, lastSeq };
}

export function cacheFromRing(samples: Sample[]): SampleCache {
	return mergeSamples(emptyCache(), samples);
}

export function series(samples: Sample[], pick: (sample: Sample) => number | null | undefined): number[] {
	return samples.map(pick).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
}

export function learnOffset(sample: Sample, receivedAt: number): number {
	return sample.ts - receivedAt;
}

export function sampleAge(sample: Sample, now: number, offset: number): number {
	return Math.max(0, Math.round((now + offset - sample.ts) / 1000));
}

export function formatAge(seconds: number): string {
	if (!Number.isFinite(seconds)) return 'unknown age';
	if (seconds < 2) return 'just now';
	if (seconds < 60) return `${seconds}s ago`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ${seconds % 60}s ago`;
	const hours = Math.floor(minutes / 60);
	return `${hours}h ${minutes % 60}m ago`;
}