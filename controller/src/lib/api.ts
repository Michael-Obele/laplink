const PARAM = 'base';
const STORAGE = 'laplink_base';

function clean(value: string): string {
	return value.trim().replace(/\/+$/, '');
}

// Pure resolution core (unit-tested in api.test.ts): a saved value that is
// empty or whitespace means same-origin, never a relative base.
export function resolveBaseValue(saved: string | null, urlBase: string | null, origin: string): string {
	const savedValue = saved === null ? '' : clean(saved);
	if (savedValue) return savedValue;
	const urlValue = urlBase === null ? '' : clean(urlBase);
	if (urlValue) return urlValue;
	return origin;
}

// Resolution order: localStorage laplink_base, then ?base= (persisted on
// first use so later navigations keep it), then same-origin. An empty saved
// base ("" or whitespace) means same-origin.
export function resolveBase(): string {
	if (typeof window === 'undefined') return '';
	const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE) : null;
	const fromUrl = new URLSearchParams(window.location.search).get(PARAM);
	if (!clean(saved ?? '') && clean(fromUrl ?? '') && typeof localStorage !== 'undefined') {
		localStorage.setItem(STORAGE, clean(fromUrl ?? ''));
	}
	return resolveBaseValue(saved, fromUrl, window.location.origin);
}

export function saveBase(value: string): string {
	const next = clean(value);
	if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE, next);
	return next;
}

export function currentBase(): string {
	if (typeof localStorage !== 'undefined') {
		const saved = clean(localStorage.getItem(STORAGE) ?? '');
		if (saved) return saved;
	}
	// Empty saved base means same-origin: never hand back a relative base,
	// so wsUrl() always produces an absolute ws:// or wss:// URL.
	return typeof window === 'undefined' ? '' : window.location.origin;
}

// Persist a base URL typed by the user (Pair/Settings) and return the
// effective base, mapping empty input to the current origin.
export function commitTypedBase(value: string): string {
	const next = saveBase(value);
	if (next) return next;
	return typeof window === 'undefined' ? '' : window.location.origin;
}

export function apiUrl(path: string): string {
	return currentBase() + path;
}

export function wsUrl(path: string): string {
	const url = apiUrl(path).replace(/^http:\/\//, 'ws://').replace(/^https:\/\//, 'wss://');
	if (url.startsWith('ws://') || url.startsWith('wss://')) return url;
	// Defensive: currentBase already maps empty to the origin, so this only
	// matters outside a browser. Never return a relative socket URL there.
	if (typeof window !== 'undefined') {
		return window.location.origin.replace(/^http:\/\//, 'ws://').replace(/^https:\/\//, 'wss://') + path;
	}
	return url;
}

export interface ApiResult<T> {
	ok: boolean;
	status: number;
	data: T | null;
	code: string | null;
	message: string | null;
}

export async function apiRequest<T>(
	path: string,
	options: { method?: string; body?: unknown; token?: string | null; signal?: AbortSignal } = {}
): Promise<ApiResult<T>> {
	const headers: Record<string, string> = {};
	if (options.body !== undefined) headers['content-type'] = 'application/json';
	if (options.token) headers.authorization = `Bearer ${options.token}`;
	let response: Response;
	try {
		response = await fetch(apiUrl(path), {
			method: options.method ?? 'GET',
			headers,
			body: options.body === undefined ? undefined : JSON.stringify(options.body),
			signal: options.signal
		});
	} catch {
		return { ok: false, status: 0, data: null, code: 'unreachable', message: 'The laptop could not be reached.' };
	}
	const text = await response.text();
	let data: unknown = null;
	if (text) {
		try { data = JSON.parse(text); } catch { data = { message: text }; }
	}
	const envelope = data && typeof data === 'object' ? data as Record<string, unknown> : {};
	return {
		ok: response.ok,
		status: response.status,
		data: data as T,
		code: typeof envelope.error === 'string' ? envelope.error : response.ok ? null : `http_${response.status}`,
		message: typeof envelope.message === 'string' ? envelope.message : response.ok ? null : response.statusText
	};
}

export function errorMessage(code: string | null, message: string | null): string {
	return message ?? code ?? 'Unknown error.';
}