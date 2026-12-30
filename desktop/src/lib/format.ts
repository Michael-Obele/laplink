export function formatBytes(bytes: number | null | undefined): string {
	if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return 'n/a';
	if (bytes < 1024) return `${bytes} B`;
	const units = ['KiB', 'MiB', 'GiB', 'TiB'];
	let value = bytes / 1024;
	let i = 0;
	while (value >= 1024 && i < units.length - 1) {
		value /= 1024;
		i++;
	}
	return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[i]}`;
}

export function formatRate(bytes: number | null | undefined): string {
	if (bytes === null || bytes === undefined) return 'n/a';
	return formatBytes(bytes) + '/s';
}

export function formatPercent(value: number | null | undefined): string {
	return value === null || value === undefined ? 'n/a' : `${Math.round(value)}%`;
}

export function formatClock(ts: number | null | undefined): string {
	if (!ts) return 'never';
	return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function formatDuration(seconds: number | null | undefined): string {
	if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return 'n/a';
	const s = Math.max(0, Math.floor(seconds));
	const days = Math.floor(s / 86400);
	const hours = Math.floor((s % 86400) / 3600);
	const mins = Math.floor((s % 3600) / 60);
	if (days > 0) return `${days}d ${hours}h`;
	if (hours > 0) return `${hours}h ${mins}m`;
	return `${mins}m ${s % 60}s`;
}

export function formatAge(seconds: number): string {
	if (seconds < 2) return 'just now';
	return `${Math.round(seconds)}s ago`;
}
