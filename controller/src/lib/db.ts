import { createReactiveDB } from 'svelte-idb/svelte';
import type { Sample, SpeedtestResult, StatusSample } from './types.ts';

export interface TransferRecord {
	id: string;
	stage_id: string;
	root_id: string;
	path: string;
	name: string;
	total_bytes: number;
	chunk_size: number;
	chunks: number;
	status: 'uploading' | 'done' | 'failed';
	created_at: number;
}

export const db = createReactiveDB({
	name: 'laplink-controller',
	version: 1,
	stores: {
		kv: { keyPath: 'key' },
		samples: { keyPath: 'key' },
		transfers: { keyPath: 'id' },
		speedtest: { keyPath: 'id' }
	}
});

async function getKv<T>(key: string): Promise<T | null> {
	const row = await db.kv.get(key);
	return row ? row.value as T : null;
}
async function setKv(key: string, value: unknown): Promise<void> {
	await db.kv.put({ key, value });
}

export const loadToken = () => getKv<string>('token');
export const saveToken = (token: string) => setKv('token', token);
export const clearToken = () => db.kv.delete('token');

// Every kv row that counts as paired state. clearPairedState deletes all of
// them so a revoke/clear cannot leave a stale device id or scope set behind
// to rehydrate on the next load. (The display snapshot is not paired state
// and is kept on purpose.)
export const PAIRED_KEYS = ['token', 'device_id', 'scopes'] as const;
export async function clearPairedState(): Promise<void> {
	await Promise.all(PAIRED_KEYS.map((key) => db.kv.delete(key)));
}
export const loadScopes = async () => (await getKv<string[]>('scopes')) ?? [];
export const saveScopes = (scopes: string[]) => setKv('scopes', scopes);
export const loadDeviceId = () => getKv<string>('device_id');
export const saveDeviceId = (id: string) => setKv('device_id', id);
export const loadSnapshot = () => getKv<StatusSample>('snapshot');
export const saveSnapshot = (sample: StatusSample) => setKv('snapshot', sample);

export async function appendSamples(samples: Sample[]): Promise<void> {
	for (const sample of samples) {
		await db.samples.put({ key: `${sample.boot}:${sample.seq}`, sample, ts: sample.ts });
	}
	const all = await db.samples.getAll();
	if (all.length > 300) {
		const ordered = all.sort((a, b) => Number(a.ts) - Number(b.ts));
		for (const row of ordered.slice(0, all.length - 300)) await db.samples.delete(row.key as string);
	}
}

export async function loadSamples(): Promise<Sample[]> {
	const all = await db.samples.getAll();
	return all
		.sort((a, b) => Number(a.ts) - Number(b.ts))
		.map((row) => row.sample as Sample)
		.slice(-300);
}

export const saveSpeedtest = async (result: SpeedtestResult) => {
	await db.speedtest.put({ id: 'last', result });
};
export const loadSpeedtest = async (): Promise<SpeedtestResult | null> => {
	const row = await db.speedtest.get('last');
	return row ? row.result as SpeedtestResult : null;
};

export const saveTransfer = async (transfer: TransferRecord) => {
	await db.transfers.put(transfer as unknown as Record<string, unknown>);
};
export const loadTransfers = async (): Promise<TransferRecord[]> => {
	return (await db.transfers.getAll()) as unknown as TransferRecord[];
};