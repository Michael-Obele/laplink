import { describe, expect, test } from 'bun:test';
import {
	authFrame, closeFrame, decodeTerminalFrame, inputFrame, isConfirmWord,
	needsConfirm, openFrame, powerBody, resizeFrame, POWER_ARGV
} from './frames.ts';

describe('terminal frame builders', () => {
	test('auth frame carries the token only when no session is given', () => {
		expect(JSON.parse(authFrame('llp_token'))).toEqual({ type: 'auth', token: 'llp_token' });
		expect(JSON.parse(authFrame('llp_token', 'sess_1'))).toEqual({ type: 'auth', token: 'llp_token', session: 'sess_1' });
	});

	test('open, input, resize and close frames use the protocol field names', () => {
		expect(JSON.parse(openFrame(120, 40))).toEqual({ type: 'open', cols: 120, rows: 40 });
		expect(JSON.parse(inputFrame('\u0003'))).toEqual({ type: 'input', data: '\u0003' });
		expect(JSON.parse(resizeFrame(80, 24))).toEqual({ type: 'resize', cols: 80, rows: 24 });
		expect(JSON.parse(closeFrame())).toEqual({ type: 'close' });
	});

	test('decode accepts every agent frame shape', () => {
		expect(decodeTerminalFrame('{"type":"opened","session":"sess_2","cols":80,"rows":24}')).toEqual({
			type: 'opened', session: 'sess_2', cols: 80, rows: 24
		});
		expect(decodeTerminalFrame('{"type":"output","data":"hello"}')).toEqual({ type: 'output', data: 'hello' });
		expect(decodeTerminalFrame('{"type":"gap","dropped_bytes":42}')).toEqual({ type: 'gap', dropped_bytes: 42 });
		expect(decodeTerminalFrame('{"type":"exited","code":0,"reason":"shell_exited"}')).toEqual({
			type: 'exited', code: 0, reason: 'shell_exited'
		});
		expect(decodeTerminalFrame('{"type":"error","code":"control_required","message":"need control"}')).toEqual({
			type: 'error', code: 'control_required', message: 'need control'
		});
	});

	test('decode refuses malformed or unknown frames', () => {
		expect(decodeTerminalFrame('not json')).toBeNull();
		expect(decodeTerminalFrame('{"type":"unknown"}')).toBeNull();
		expect(decodeTerminalFrame('{"type":"output","data":123}')).toBeNull();
	});
});

describe('power confirm logic', () => {
	test('only reboot and shutdown need the typed word', () => {
		expect(needsConfirm('reboot')).toBe(true);
		expect(needsConfirm('shutdown')).toBe(true);
		expect(needsConfirm('sleep')).toBe(false);
		expect(needsConfirm('lock')).toBe(false);
	});

	test('confirm word is exact after trimming', () => {
		expect(isConfirmWord('confirm')).toBe(true);
		expect(isConfirmWord(' confirm ')).toBe(true);
		expect(isConfirmWord('Confirm')).toBe(false);
		expect(isConfirmWord('')).toBe(false);
	});

	test('body carries the typed word only for destructive actions', () => {
		expect(powerBody('sleep', '')).toBeUndefined();
		expect(JSON.parse(powerBody('reboot', 'confirm')!)).toEqual({ confirm: 'confirm' });
		expect(JSON.parse(powerBody('shutdown', 'wrong')!)).toEqual({ confirm: 'wrong' });
	});

	test('displayed argv matches the agent allowlist', () => {
		expect(POWER_ARGV.sleep).toEqual(['systemctl', 'suspend']);
		expect(POWER_ARGV.lock).toEqual(['loginctl', 'lock-session']);
		expect(POWER_ARGV.reboot).toEqual(['systemctl', 'reboot']);
		expect(POWER_ARGV.shutdown).toEqual(['systemctl', 'poweroff']);
	});
});