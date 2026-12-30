import { baseUrl, deviceId, loadScopes, setBaseUrl, setDeviceId, setScopes, setToken, token } from './api.ts';

export type Connection = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'offline';

export const session = $state({
	base: baseUrl(),
	token: token(),
	deviceId: deviceId(),
	scopes: loadScopes(),
	connection: 'idle' as Connection
});

export function syncSession(): void {
	session.base = baseUrl();
	session.token = token();
	session.deviceId = deviceId();
	session.scopes = loadScopes();
}

export function savePairing(nextToken: string, nextDeviceId: string, nextScopes: string[]): void {
	setToken(nextToken);
	setDeviceId(nextDeviceId);
	setScopes(nextScopes);
	syncSession();
}

export function clearPairing(): void {
	setToken(null);
	setDeviceId(null);
	setScopes([]);
	session.connection = 'idle';
	syncSession();
}

export function updateBase(next: string): string {
	const saved = setBaseUrl(next);
	session.base = saved;
	return saved;
}

export function hasScope(scope: string): boolean {
	return session.scopes.includes(scope);
}
