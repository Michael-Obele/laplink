<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { Button, Card, TextField } from 'material/svelte';
	import Notice from '#lib/components/Notice.svelte';
	import { wsUrl } from '#lib/api.ts';
	import { authFrame, closeFrame, decodeTerminalFrame, inputFrame, KEY_BAR, openFrame, resizeFrame } from '#lib/frames.ts';
	import { hydrateSession, session } from '#lib/session.svelte.ts';
	import { icons } from '#lib/nav.ts';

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

<Card variant="outlined" headline="Terminal">
	{#snippet headerAction()}
		<span
			class="rounded-pill px-3 py-1 text-label-medium font-medium"
			class:bg-primary-container={status === 'live'}
			class:text-on-primary-container={status === 'live'}
			class:bg-error-container={status === 'error'}
			class:text-on-error-container={status === 'error'}
			class:bg-tertiary-container={status !== 'live' && status !== 'error'}
			class:text-on-tertiary-container={status !== 'live' && status !== 'error'}
		>{status}</span>
	{/snippet}

	<p class="mb-4 text-body-medium text-on-surface-variant">Login shell on the laptop over /ws/terminal. Output is never stored by this app.</p>
	<Notice tone="warning" message="Passwords belong only at a sudo prompt. This app never asks for your password." />

	{#if !session.token}
		<div class="mt-4 space-y-2">
			<Notice tone="info" message="No device token yet. Open pairing first." />
			<Button size="m" onclick={() => goto('/pair')}>Open pairing</Button>
		</div>
	{:else if controlRequired}
		<div class="mt-4">
			<Notice tone="error" label="control_required" message="This device cannot open a terminal. The token is valid for read (and possibly write), but the terminal needs the control scope. Scopes are granted only at the PC terminal." />
			<p class="mt-2 rounded-tile bg-surface-container-high px-4 py-3 font-mono text-body-medium">
				laplink admin devices confirm {session.deviceId || '<device-id>'} --control
			</p>
			<p class="mt-2 text-body-medium text-on-surface-variant">Then reconnect. This app can never widen its own scopes.</p>
		</div>
	{/if}

	{#if status === 'error' && !controlRequired}
		<div class="mt-4"><Notice tone="error" label={errorCode} message={errorText} /></div>
	{/if}
	{#if status === 'disconnected'}
		<div class="mt-4"><Notice tone="warning" message="Shell still running on the laptop for 120 seconds. Reattach replays the output ring." /></div>
	{/if}
	{#if status === 'ended'}
		<div class="mt-4"><Notice tone="info" message={`Session ended: ${endReason || 'unknown reason'}. Open a fresh session to continue.`} /></div>
	{/if}

	<div bind:this={box} class="mt-4 h-[46vh] min-h-56 rounded-tile bg-surface-container-lowest">
		<pre
			bind:this={pre}
			role="log"
			aria-label="Terminal output"
			class="h-full overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-body-medium text-on-surface"
		>{output || (session.token ? 'Terminal idle. Open a session to see shell output here.' : 'Pair this device to open a terminal.')}</pre>
	</div>

	<div class="mt-4 -mx-1 flex gap-2 overflow-x-auto px-1 pb-2">
		{#each KEY_BAR as key (key.label)}
			<Button variant="outlined" size="m" onclick={() => sendData(key.data)} disabled={status !== 'live'}>{key.label}</Button>
		{/each}
	</div>

	<div class="mt-2 flex flex-wrap gap-2">
		<Button
			size="m"
			icon={icons.terminal}
			onclick={() => { watchResize(); connect(false); }}
			disabled={status === 'live' || status === 'connecting' || !session.token}
		>{sessionId ? 'New session' : 'Open terminal'}</Button>
		{#if canReattach}<Button variant="outlined" size="m" onclick={() => connect(true)}>Reattach</Button>{/if}
		{#if status === 'live'}
			<Button variant="outlined" size="m" icon={icons.close} onclick={closeSession}>Close session</Button>
		{/if}
	</div>

	{#if sessionId}
		<p class="mt-2 font-mono text-label-medium text-on-surface-variant">Session {sessionId}</p>
	{/if}

	<form class="mt-4 flex items-end gap-2" onsubmit={(event) => { event.preventDefault(); sendLine(); }}>
		<div class="min-w-0 flex-1">
			<TextField
				label="Command"
				bind:value={line}
				enterkeyhint="send"
				supportingText="No password field exists here; sudo asks in the terminal itself."
				disabled={status !== 'live'}
			/>
		</div>
		<Button type="submit" size="m" disabled={status !== 'live'}>Send</Button>
	</form>
</Card>
