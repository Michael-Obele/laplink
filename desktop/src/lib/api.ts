import { fetch as tauriFetch } from '@tauri-apps/plugin-http';

export const DEFAULT_BASE = 'http://127.0.0.1:4319';

// WebKit enforces CORS on cross-origin fetch from the devUrl origin to the
// laptop agent. Inside Tauri, route HTTP through the scoped Rust http plugin.
export function agentFetch(input: string, init?: RequestInit): Promise<Response> {
	if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
		return tauriFetch(input, init as Parameters<typeof tauriFetch>[1]);
	}
	return fetch(input, init);
}

const KEYS = {
	base: 'laplink_base',
	token: 'laplink_token',
	deviceId: 'laplink_device_id',
	scopes: 'laplink_scopes',
	roots: 'laplink_roots'
};

function clean(value: string | null | undefined): string {
	return (value ?? '').trim().replace(/\/+$/, '');
}

export function loadStored(key: keyof typeof KEYS): string | null {
	if (typeof localStorage === 'undefined') return null;
	return localStorage.getItem(KEYS[key]);
}

export function storeValue(key: keyof typeof KEYS, value: string | null): void {
	if (typeof localStorage === 'undefined') return;
	if (value === null) localStorage.removeItem(KEYS[key]);
	else localStorage.setItem(KEYS[key], value);
}

export function baseUrl(): string {
	return clean(loadStored('base')) || DEFAULT_BASE;
}

export function setBaseUrl(value: string): string {
	const next = clean(value) || DEFAULT_BASE;
	storeValue('base', next);
	return next;
}

export function token(): string | null {
	return loadStored('token');
}

export function setToken(value: string | null): void {
	storeValue('token', value);
}

export function deviceId(): string | null {
	return loadStored('deviceId');
}

export function setDeviceId(value: string | null): void {
	storeValue('deviceId', value);
}

export function loadScopes(): string[] {
	const raw = loadStored('scopes');
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string') : [];
	} catch {
		return [];
	}
}

export function setScopes(scopes: string[]): void {
	storeValue('scopes', JSON.stringify(scopes));
}

export function loadRoots(): string[] {
	const raw = loadStored('roots');
	if (!raw) return ['laplink'];
	try {
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string') : ['laplink'];
	} catch {
		return ['laplink'];
	}
}

export function setRoots(roots: string[]): void {
	storeValue('roots', JSON.stringify(roots.filter((r) => r.trim().length > 0)));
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
	options: { method?: string; body?: unknown; rawBody?: BodyInit; auth?: boolean; headers?: Record<string, string>; signal?: AbortSignal } = {}
): Promise<ApiResult<T>> {
	const headers: Record<string, string> = { ...(options.headers ?? {}) };
	if (options.body !== undefined) headers['content-type'] = 'application/json';
	if ((options.auth ?? true) && token()) headers.authorization = `Bearer ${token()}`;
	let response: Response;
	try {
		response = await agentFetch(baseUrl() + path, {
			method: options.method ?? 'GET',
			headers,
			body: options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
			signal: options.signal
		});
	} catch {
		return { ok: false, status: 0, data: null, code: 'unreachable', message: 'The laptop could not be reached at ' + baseUrl() + '.' };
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

export function wsUrl(path: string): string {
	return baseUrl().replace(/^http:\/\//, 'ws://').replace(/^https:\/\//, 'wss://') + path;
}

export function errorMessage(result: ApiResult<unknown>): string {
	return result.message ?? result.code ?? 'Unknown error.';
}
