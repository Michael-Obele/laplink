export interface PhoneInfo {
	percent: number | null;
	charging: boolean | null;
	model: string | null;
	platform: string | null;
	reason: string | null;
}

// Native path (Capacitor Android wrap): Device plugin battery and model.
// Imported lazily and only used on a native platform, so the plain browser
// build and the unit tests never touch the native bridge.
async function nativePhoneInfo(): Promise<PhoneInfo | null> {
	try {
		const { Capacitor } = await import('@capacitor/core');
		if (!Capacitor.isNativePlatform()) return null;
		const { Device } = await import('@capacitor/device');
		const [battery, info] = await Promise.all([Device.getBatteryInfo(), Device.getInfo()]);
		return {
			percent: typeof battery.batteryLevel === 'number' ? Math.round(battery.batteryLevel * 100) : null,
			charging: typeof battery.isCharging === 'boolean' ? battery.isCharging : null,
			model: info.model ? info.model : null,
			platform: info.platform ?? null,
			reason: null
		};
	} catch {
		return null;
	}
}

type BatteryLike = { level: number; charging: boolean; addEventListener?: (type: string, listener: () => void) => void };

export async function readPhoneInfo(): Promise<PhoneInfo> {
	const fromPlugin = await nativePhoneInfo();
	if (fromPlugin) return fromPlugin;
	if (typeof navigator !== 'undefined' && 'getBattery' in navigator) {
		try {
			const battery = await (navigator as Navigator & { getBattery: () => Promise<BatteryLike> }).getBattery();
			return {
				percent: Math.round(battery.level * 100),
				charging: battery.charging,
				model: null,
				platform: 'browser battery api',
				reason: null
			};
		} catch { /* fall through */ }
	}
	return { percent: null, charging: null, model: null, platform: null, reason: 'phone_battery_unavailable' };
}

// Re-reads on battery change events when the installed plugin offers them
// (guarded: @capacitor/device 9.x typings expose no addListener event) and
// whenever the app returns to the foreground. Returns an unsubscribe fn.
export async function subscribePhoneInfo(onInfo: (info: PhoneInfo) => void): Promise<() => void> {
	let handle: { remove: () => void | Promise<void> } | null = null;
	const refresh = (): void => { void readPhoneInfo().then(onInfo); };
	const onVisible = (): void => { if (document.visibilityState === 'visible') refresh(); };
	if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
	try {
		const { Capacitor } = await import('@capacitor/core');
		if (Capacitor.isNativePlatform()) {
			const { Device } = await import('@capacitor/device');
			const addListener = (Device as { addListener?: unknown }).addListener;
			if (typeof addListener === 'function') {
				const listen = addListener as (event: string, listener: () => void) => Promise<{ remove: () => Promise<void> }>;
				handle = await listen('batteryLevelChange', refresh);
			}
		}
	} catch { /* no battery event available; foreground refresh still applies */ }
	return () => {
		if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
		try { void Promise.resolve(handle?.remove()).catch(() => {}); } catch { /* already gone */ }
	};
}

export interface LowBatteryReading {
	percent: number | null;
	plugged: boolean | null;
	state: string | null;
}

export function isDischarging(reading: LowBatteryReading): boolean {
	return reading.plugged === false || /discharg/i.test(reading.state ?? '');
}

// Pure crossing decision: fire once at 20% or below while discharging,
// re-arm above 20% or when plugged in. Thread `notified` between samples.
export function nextLowBatteryDecision(reading: LowBatteryReading, notified: boolean): { fire: boolean; notified: boolean } {
	if (reading.percent === null) return { fire: false, notified };
	if (reading.percent > 20 || !isDischarging(reading)) return { fire: false, notified: false };
	return notified ? { fire: false, notified: true } : { fire: true, notified: true };
}

export function buildLowBatteryNotification(percent: number) {
	return {
		id: 2001,
		title: 'Laplink: laptop battery low',
		body: `Laptop battery is at ${Math.round(percent)}% and discharging.`,
		// Immediate notification: no exact alarm, so Android 12+ never
		// bounces to the Alarms and reminders settings screen.
		isExactNotification: false
	};
}

export function chargingLabel(charging: boolean | null): string {
	return charging === null ? 'unknown' : charging ? 'charging' : 'not charging';
}

// Local notification for the laptop battery at 20% or below while
// discharging. Native only, permission-gated, never throws.
export async function notifyLowLaptopBattery(percent: number): Promise<boolean> {
	try {
		const { Capacitor } = await import('@capacitor/core');
		if (!Capacitor.isNativePlatform()) return false;
		const { LocalNotifications } = await import('@capacitor/local-notifications');
		let display = (await LocalNotifications.checkPermissions()).display;
		if (display === 'prompt' || display === 'prompt-with-rationale') {
			display = (await LocalNotifications.requestPermissions()).display;
		}
		if (display !== 'granted') return false;
		await LocalNotifications.schedule({ notifications: [buildLowBatteryNotification(percent)] });
		return true;
	} catch {
		return false;
	}
}
