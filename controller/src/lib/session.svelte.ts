import { resolveBase } from './api.ts';
import { clearPairedState, loadDeviceId, loadScopes, loadToken, saveDeviceId, saveScopes, saveToken } from './db.ts';

export type Connection = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'offline';

export const session = $state({
	base: '',
	token: null as string | null,
	scopes: [] as string[],
	deviceId: null as string | null,
	hydrated: false,
	connection: 'idle' as Connection
});

export async function hydrateSession(): Promise<void> {
	session.base = resolveBase();
	session.token = await loadToken();
	session.scopes = await loadScopes();
	session.deviceId = await loadDeviceId();
	session.hydrated = true;
}

export async function setPaired(token: string, deviceId: string, scopes: string[]): Promise<void> {
	session.token = token;
	session.deviceId = deviceId;
	session.scopes = scopes;
	await Promise.all([saveToken(token), saveDeviceId(deviceId), saveScopes(scopes)]);
}

export async function clearPaired(): Promise<void> {
	session.token = null;
	session.deviceId = null;
	session.scopes = [];
	session.connection = 'idle';
	await clearPairedState();
}

export function hasScope(scope: string): boolean {
	return session.scopes.includes(scope);
}