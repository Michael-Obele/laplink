export interface RootChoice {
	id: string;
	writable: boolean;
}

const KEY = 'laplink_roots';

// The agent does not publish root ids over HTTP (add `roots` is PC CLI only),
// so the phone stores the ids the owner enters once in Settings. Local only.
export function loadRoots(): RootChoice[] {
	if (typeof localStorage === 'undefined') return [];
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
		if (!Array.isArray(parsed)) return [];
		return parsed
			.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null)
			.map((row) => ({ id: String(row.id ?? ''), writable: row.writable === true }))
			.filter((row) => row.id.length > 0);
	} catch { return []; }
}

export function saveRoots(roots: RootChoice[]): void {
	if (typeof localStorage === 'undefined') return;
	localStorage.setItem(KEY, JSON.stringify(roots));
}

export function parseRootLine(value: string, writable: boolean): RootChoice[] {
	const ids = value.split(/[\s,]+/).map((id) => id.trim()).filter(Boolean);
	return ids.map((id) => ({ id, writable }));
}