import { fetch as tauriFetch } from '@tauri-apps/plugin-http';

// Local dev fallback. Normal use stores the Tailscale HTTPS MagicDNS base in localStorage.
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

// The Tauri CSP and HTTP capability pin the agent to Tailscale HTTPS MagicDNS
// (*.ts.net, default 443 or an explicit private Serve port such as 8443) for
// normal use and loopback port 4319 for local development. Refuse any other
// base so the UI cannot silently diverge from that config.
const TAILSCALE_HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+ts\.net$/i;

export function isAgentBase(value: string): boolean {
	try {
		const url = new URL(clean(value));
		if (url.pathname !== '/' && url.pathname !== '') return false;
		if (url.search || url.hash || url.username || url.password) return false;
		if (url.protocol === 'https:') {
			if (url.port !== '') {
				const port = Number(url.port);
				if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
			}
			return TAILSCALE_HOST_RE.test(url.hostname);
		}
		if (url.protocol === 'http:') {
			return url.port === '4319' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
		}
		return false;
	} catch {
		return false;
	}
}

export function baseUrl(): string {
	const saved = clean(loadStored('base'));
	return saved && isAgentBase(saved) ? saved : DEFAULT_BASE;
}

export function setBaseUrl(value: string): string {
	const next = clean(value) || DEFAULT_BASE;
	if (!isAgentBase(next)) return baseUrl();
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

export interface RootChoice {
	id: string;
	writable: boolean;
}

function dedupeRoots(roots: RootChoice[]): RootChoice[] {
	const byId = new Map<string, RootChoice>();
	for (const root of roots) {
		const id = root.id.trim();
		if (!id) continue;
		const previous = byId.get(id);
		// If an id appears in both read and write lists, writable wins so an
		// owner's write grant is not silently downgraded to read-only.
		byId.set(id, { id, writable: (previous?.writable ?? false) || root.writable });
	}
	return [...byId.values()];
}

// The agent does not publish root ids over HTTP, so this desktop stores the
// ids the owner enters in Settings along with their writable flag. Local only.
export function loadRoots(): RootChoice[] {
	const raw = loadStored('roots');
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return dedupeRoots(
			parsed
				.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null)
				.map((row) => ({ id: String(row.id ?? ''), writable: row.writable === true }))
		);
	} catch {
		return [];
	}
}

export function setRoots(roots: RootChoice[]): void {
	storeValue('roots', JSON.stringify(dedupeRoots(roots)));
}

export function parseRootLine(value: string, writable: boolean): RootChoice[] {
	return dedupeRoots(
		value
			.split(/[\n,]/)
			.map((id) => ({ id: id.trim(), writable }))
	);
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
