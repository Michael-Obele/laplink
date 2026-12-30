import { describe, expect, test } from 'bun:test';
import {
	buildLowBatteryNotification, chargingLabel, nextLowBatteryDecision,
	type LowBatteryReading
} from './phone.ts';

function reading(percent: number | null, plugged: boolean | null = false, state: string | null = 'discharging'): LowBatteryReading {
	return { percent, plugged, state };
}

describe('low battery crossing decision (pure helper)', () => {
	test('fires once at the crossing to 20 while discharging, then stays quiet', () => {
		const d1 = nextLowBatteryDecision(reading(20), false);
		expect(d1).toEqual({ fire: true, notified: true });
		const d2 = nextLowBatteryDecision(reading(19), d1.notified);
		expect(d2).toEqual({ fire: false, notified: true });
		const d3 = nextLowBatteryDecision(reading(15), d2.notified);
		expect(d3).toEqual({ fire: false, notified: true });
	});

	test('does not fire at 21', () => {
		expect(nextLowBatteryDecision(reading(21), false)).toEqual({ fire: false, notified: false });
	});

	test('re-arms after rising above 20', () => {
		const fired = nextLowBatteryDecision(reading(20), false);
		const recovered = nextLowBatteryDecision(reading(21), fired.notified);
		expect(recovered).toEqual({ fire: false, notified: false });
		const again = nextLowBatteryDecision(reading(20), recovered.notified);
		expect(again).toEqual({ fire: true, notified: true });
	});

	test('no fire when plugged in or charging', () => {
		expect(nextLowBatteryDecision(reading(10, true, 'charging'), false)).toEqual({ fire: false, notified: false });
		expect(nextLowBatteryDecision(reading(10, null, 'charging'), false)).toEqual({ fire: false, notified: false });
		// State-only discharging (plugged unknown) still fires.
		expect(nextLowBatteryDecision(reading(10, null, 'Discharging'), false)).toEqual({ fire: true, notified: true });
	});

	test('null percent leaves the notified state unchanged', () => {
		expect(nextLowBatteryDecision(reading(null), true)).toEqual({ fire: false, notified: true });
		expect(nextLowBatteryDecision(reading(null), false)).toEqual({ fire: false, notified: false });
	});
});

describe('low battery notification payload', () => {
	test('is an immediate inexact notification with a stable id', () => {
		const n = buildLowBatteryNotification(20);
		expect(n.id).toBe(2001);
		expect(n.isExactNotification).toBe(false);
		expect(n.title).toBe('Laplink: laptop battery low');
		expect(n.body).toBe('Laptop battery is at 20% and discharging.');
	});

	test('rounds the percent in the body', () => {
		expect(buildLowBatteryNotification(19.6).body).toBe('Laptop battery is at 20% and discharging.');
	});
});

describe('charging label', () => {
	test('names all three states', () => {
		expect(chargingLabel(true)).toBe('charging');
		expect(chargingLabel(false)).toBe('not charging');
		expect(chargingLabel(null)).toBe('unknown');
	});
});
