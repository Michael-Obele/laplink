import { parseTerminalFrame } from './validation.ts';

export type TerminalFrame =
	| { type: 'opened'; session: string; cols: number; rows: number }
	| { type: 'output'; data: string }
	| { type: 'gap'; dropped_bytes: number }
	| { type: 'exited'; code: number | null; reason: string }
	| { type: 'error'; code: string | null; message: string | null };

export const KEY_BAR = [
	{ label: 'Ctrl-C', data: '\u0003' },
	{ label: 'Ctrl-Z', data: '\u001a' },
	{ label: 'Tab', data: '\t' },
	{ label: 'Esc', data: '\u001b' },
	{ label: 'Up', data: '\u001b[A' },
	{ label: 'Down', data: '\u001b[B' },
	{ label: 'Left', data: '\u001b[D' },
	{ label: 'Right', data: '\u001b[C' }
] as const;

export function authFrame(token: string, session?: string | null): string {
	return JSON.stringify(session ? { type: 'auth', token, session } : { type: 'auth', token });
}
export function openFrame(cols: number, rows: number): string {
	return JSON.stringify({ type: 'open', cols, rows });
}
export function inputFrame(data: string): string {
	return JSON.stringify({ type: 'input', data });
}
export function resizeFrame(cols: number, rows: number): string {
	return JSON.stringify({ type: 'resize', cols, rows });
}
export function closeFrame(): string {
	return JSON.stringify({ type: 'close' });
}

export function decodeTerminalFrame(raw: string): TerminalFrame | null {
	let parsed: unknown;
	try { parsed = JSON.parse(raw); } catch { return null; }
	const result = parseTerminalFrame(parsed);
	if (!result.success) return null;
	const f = result.output;
	switch (f.type) {
		case 'opened': return { type: 'opened', session: f.session ?? '', cols: f.cols ?? 80, rows: f.rows ?? 24 };
		case 'output': return { type: 'output', data: f.data ?? '' };
		case 'gap': return { type: 'gap', dropped_bytes: f.dropped_bytes ?? 0 };
		case 'exited': return { type: 'exited', code: typeof f.code === 'number' ? f.code : null, reason: f.reason ?? 'unknown' };
		case 'error': return {
			type: 'error',
			code: typeof f.code === 'string' ? f.code : null,
			message: f.message ?? null
		};
	}
}

export function isConfirmWord(value: string): boolean {
	return value.trim() === 'confirm';
}
export function needsConfirm(action: string): boolean {
	return action === 'reboot' || action === 'shutdown';
}
export function powerBody(action: string, typed: string): string | undefined {
	return needsConfirm(action) ? JSON.stringify({ confirm: typed.trim() }) : undefined;
}

// Mirrors agent/src/power.ts. The dialog must name the argv that the agent
// spawns; previewing it with a POST would execute the action when power is
// enabled on the laptop, so the allowlisted argv is reproduced here.
export const POWER_ARGV: Record<string, string[]> = {
	sleep: ['systemctl', 'suspend'],
	lock: ['loginctl', 'lock-session'],
	reboot: ['systemctl', 'reboot'],
	shutdown: ['systemctl', 'poweroff']
};
export const POWER_LABEL: Record<string, string> = {
	sleep: 'Sleep',
	lock: 'Lock session',
	reboot: 'Restart',
	shutdown: 'Shut down'
};
export const POWER_EFFECT: Record<string, string> = {
	sleep: 'Suspends the laptop. The stream stops and the last snapshot stays on screen.',
	lock: 'Locks the desktop session. Nothing is saved or closed.',
	reboot: 'Restarts the laptop. Open programs are closed by the operating system.',
	shutdown: 'Powers the laptop off. It will not come back automatically.'
};