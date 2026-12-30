import { describe, expect, test } from 'bun:test';
import { DEFAULT_BASE, wsUrl } from './api.ts';
import { authFrame, closeFrame, decodeTerminalFrame, needsConfirm, openFrame, POWER_ARGV } from './frames.ts';

describe('desktop agent connection', () => {
	test('defaults to loopback agent and derives ws URLs', () => {
		expect(DEFAULT_BASE).toBe('http://127.0.0.1:4319');
		expect(wsUrl('/ws/metrics')).toBe('ws://127.0.0.1:4319/ws/metrics');
	});

	test('terminal frames encode and decode', () => {
		expect(JSON.parse(authFrame('tok'))).toEqual({ type: 'auth', token: 'tok' });
		expect(JSON.parse(openFrame(80, 24))).toEqual({ type: 'open', cols: 80, rows: 24 });
		expect(JSON.parse(closeFrame())).toEqual({ type: 'close' });
		expect(decodeTerminalFrame('{"type":"output","data":"hi"}')).toEqual({ type: 'output', data: 'hi' });
		expect(decodeTerminalFrame('not-json')).toBeNull();
	});

	test('power guard matches agent allowlist', () => {
		expect(needsConfirm('reboot')).toBe(true);
		expect(needsConfirm('shutdown')).toBe(true);
		expect(needsConfirm('lock')).toBe(false);
		expect(POWER_ARGV.lock).toEqual(['loginctl', 'lock-session']);
		expect(POWER_ARGV.shutdown).toEqual(['systemctl', 'poweroff']);
	});
});
