<script lang="ts">
	import { onMount } from 'svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { wsUrl } from '#lib/api.ts';
	import { authFrame, closeFrame, decodeTerminalFrame, inputFrame, KEY_BAR, openFrame, resizeFrame } from '#lib/frames.ts';
	import { hydrateSession, session } from '#lib/session.svelte.ts';

	type Status = 'idle' | 'connecting' | 'live' | 'disconnected' | 'ended' | 'error';

	let status = $state<Status>('idle');
	let output = $state('');
	let line = $state('');
	let sessionId = $state('');
	let endReason = $state('');
	let errorCode = $state('');
	let errorText = $state('');

	let socket: WebSocket | null = null;
	let box: HTMLDivElement | null = null;
	let pre: HTMLPreElement | null = null;
	let intentionalClose = false;
	let lastCols = 80;
	let lastRows = 24;
	let observer: ResizeObserver | null = null;

	onMount(() => {
		void hydrateSession();
		return () => {
			observer?.disconnect();
			try { socket?.send(closeFrame()); } catch { /* already closed */ }
			socket?.close();
			socket = null;
		};
	});

	$effect(() => {
		void output.length;
		if (pre) pre.scrollTop = pre.scrollHeight;
	});

	function measure(): { cols: number; rows: number } {
		if (!box) return { cols: 80, rows: 24 };
		const cols = Math.max(20, Math.min(300, Math.floor(box.clientWidth / 7.3) || 80));
		const rows = Math.max(5, Math.min(200, Math.floor(box.clientHeight / 16) || 24));
		return { cols, rows };
	}

	function connect(reattach: boolean): void {
		if (!session.token) return;
		try { socket?.close(); } catch { /* already closed */ }
		intentionalClose = false;
		status = 'connecting';
		endReason = '';
		errorCode = '';
		errorText = '';
		if (!reattach) output = '';
		const ws = new WebSocket(wsUrl('/ws/terminal'));
		socket = ws;
		ws.onopen = () => {
			ws.send(authFrame(session.token!, reattach ? sessionId : null));
			if (!reattach) {
				const size = measure();
				lastCols = size.cols;
				lastRows = size.rows;
				ws.send(openFrame(size.cols, size.rows));
			}
		};
		ws.onmessage = (event) => {
			const frame = decodeTerminalFrame(String(event.data));
			if (!frame) return;
			if (frame.type === 'opened') {
				sessionId = frame.session;
				status = 'live';
			} else if (frame.type === 'output') {
				output = (output + frame.data).slice(-262144);
			} else if (frame.type === 'gap') {
				output = (output + '\n[gap: ' + frame.dropped_bytes + ' bytes dropped]\n').slice(-262144);
			} else if (frame.type === 'exited') {
				status = 'ended';
				endReason = frame.reason + ' (code ' + (frame.code === null ? 'none' : String(frame.code)) + ')';
			} else if (frame.type === 'error') {
				errorCode = frame.code ?? 'error';
				errorText = frame.message ?? 'The agent refused this terminal.';
				status = 'error';
			}
		};
		ws.onclose = () => {
			if (socket !== ws) return;
			if (intentionalClose) { status = 'ended'; if (!endReason) endReason = 'closed_by_user'; return; }
			if (status === 'live' || status === 'connecting') {
				status = sessionId && !endReason ? 'disconnected' : 'ended';
			}
		};
		ws.onerror = () => { try { ws.close(); } catch { /* already closed */ } };
	}

	function watchResize(): void {
		if (!box || observer) return;
		observer = new ResizeObserver(() => {
			if (status !== 'live' || !socket || socket.readyState !== 1) return;
			const size = measure();
			if (size.cols !== lastCols || size.rows !== lastRows) {
				lastCols = size.cols;
				lastRows = size.rows;
				socket.send(resizeFrame(size.cols, size.rows));
			}
		});
		observer.observe(box);
	}

	function sendData(data: string): void {
		if (socket && socket.readyState === 1 && status === 'live') socket.send(inputFrame(data));
	}

	function sendLine(): void {
		if (!line) return;
		sendData(line + '\r');
		line = '';
	}

	function closeSession(): void {
		intentionalClose = true;
		if (socket && socket.readyState === 1) socket.send(closeFrame());
	}

	const controlRequired = $derived(errorCode === 'control_required');
	const canReattach = $derived(status === 'disconnected' && sessionId.length > 0 && !endReason);
</script>

<div class="space-y-3">
	<Card.Root>
		<Card.Header>
			<div>
				<Card.Title>Terminal</Card.Title>
				<Card.Description>Login shell on the laptop over /ws/terminal. Output is never stored by this app.</Card.Description>
			</div>
			<Badge variant={status === 'live' ? 'default' : status === 'error' ? 'destructive' : 'outline'}>{status}</Badge>
		</Card.Header>
		<Card.Content class="space-y-2">
			<p class="rounded-md border border-amber-900/60 bg-amber-950/20 p-2 text-[11px] leading-relaxed text-amber-200/90">
				Passwords belong only at a sudo prompt. This app never asks for your password.
			</p>

			{#if !session.token}
				<p class="text-xs text-slate-300">No device token yet. <a class="text-sky-400 underline" href="/pair">Open pairing</a> first.</p>
			{:else if controlRequired}
				<div class="rounded-md border border-red-900 bg-red-950/30 p-3 text-xs leading-relaxed text-red-100">
					<p class="font-semibold">control_required: this device cannot open a terminal.</p>
					<p class="mt-1 text-red-200/80">
						The token is valid for read (and possibly write), but the terminal needs the control scope.
						Scopes are granted only at the PC terminal. On the laptop run:
					</p>
					<p class="mt-1 font-mono text-[11px]">laplink admin devices confirm {session.deviceId || '<device-id>'} --control</p>
					<p class="mt-1 text-red-200/80">Then reconnect. This app can never widen its own scopes.</p>
				</div>
			{/if}

			{#if status === 'error' && !controlRequired}
				<p class="rounded-md border border-red-900 bg-red-950/30 p-2 font-mono text-[11px] text-red-200">{errorCode}: {errorText}</p>
			{/if}
			{#if status === 'disconnected'}
				<p class="rounded-md border border-amber-900/60 bg-amber-950/20 p-2 text-[11px] text-amber-200">
					Shell still running on the laptop for 120 seconds. Reattach replays the output ring.
				</p>
			{/if}
			{#if status === 'ended'}
				<p class="rounded-md border border-slate-700 bg-slate-950/60 p-2 text-[11px] text-slate-200">
					Session ended: {endReason || 'unknown reason'}. Open a fresh session to continue.
				</p>
			{/if}

			<div bind:this={box} class="h-[46vh] min-h-56 rounded-lg border border-slate-800 bg-black">
				<pre bind:this={pre} class="h-full overflow-auto whitespace-pre-wrap break-words p-2 font-mono text-[11px] leading-4 text-slate-200">{output || ' '}</pre>
			</div>

			<div class="flex flex-wrap items-center gap-1.5">
				{#each KEY_BAR as key (key.label)}
					<Button size="sm" variant="outline" onclick={() => sendData(key.data)} disabled={status !== 'live'}>{key.label}</Button>
				{/each}
				<span class="mx-1 text-slate-700">|</span>
				<Button size="sm" onclick={() => { watchResize(); connect(false); }} disabled={status === 'live' || status === 'connecting'}>{sessionId ? 'New session' : 'Open terminal'}</Button>
				{#if canReattach}<Button size="sm" variant="outline" onclick={() => connect(true)}>Reattach</Button>{/if}
				{#if status === 'live'}<Button size="sm" variant="destructive" onclick={closeSession}>Close session</Button>{/if}
				{#if sessionId}<span class="ml-auto font-mono text-[10px] text-slate-500">{sessionId}</span>{/if}
			</div>

			<form class="flex gap-2" onsubmit={(event) => { event.preventDefault(); sendLine(); }}>
				<Input
					bind:value={line}
					placeholder="Type a command and press Enter. No password field exists here; sudo asks in the terminal itself."
					ariaLabel="Terminal input"
					disabled={status !== 'live'}
				/>
				<Button type="submit" size="sm" disabled={status !== 'live'}>Send</Button>
			</form>
			<p class="text-[10px] text-slate-500">Cols and rows follow this box via ResizeObserver. Ctrl-C, Ctrl-Z, Tab, Esc and arrows travel as input bytes.</p>
		</Card.Content>
	</Card.Root>
</div>