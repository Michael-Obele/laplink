import type { Reasons } from './types.ts';

export function formatBytes(value: number | null | undefined, digits = 1): string {
	if (typeof value !== 'number' || !Number.isFinite(value)) return 'unknown';
	const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
	let n = value;
	let i = 0;
	while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
	return `${n.toFixed(i === 0 ? 0 : digits)} ${units[i]}`;
}

export function formatRate(value: number | null | undefined): string {
	if (typeof value !== 'number' || !Number.isFinite(value)) return 'unknown';
	return `${formatBytes(value)}/s`;
}

export function formatPercent(value: number | null | undefined): string {
	return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(value < 10 ? 1 : 0)}%` : 'unknown';
}

export function formatDuration(value: number | null | undefined): string {
	if (typeof value !== 'number' || !Number.isFinite(value)) return 'unknown';
	if (value < 60) return `${Math.round(value)}s`;
	const minutes = Math.round(value / 60);
	if (minutes < 60) return `${minutes} min`;
	const hours = Math.floor(minutes / 60);
	return `${hours}h ${minutes % 60}m`;
}

export function formatClock(ms: number | null | undefined): string {
	if (typeof ms !== 'number' || !Number.isFinite(ms)) return 'never';
	return new Date(ms).toLocaleString();
}

// Null fields show the reader's named reason, never a zero.
export function valueOrReason(
	value: number | string | boolean | null | undefined,
	reasons: Reasons | undefined,
	field: string,
	formatter: (value: number) => string = (n) => String(n)
): string {
	if (value === null || value === undefined) {
		return reasons?.[field] ? `unavailable: ${reasons[field]}` : 'unavailable: no reason given';
	}
	if (typeof value === 'number') return formatter(value);
	if (typeof value === 'boolean') return value ? 'yes' : 'no';
	return value;
}

export function reasonText(reason: string | null | undefined, fallback: string): string {
	return reason ? `unavailable: ${reason}` : fallback;
}