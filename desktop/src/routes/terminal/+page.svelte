<script lang="ts">
	import { onMount } from 'svelte';
	import * as Alert from '$lib/components/ui/alert/index.js';
	import * as Card from '$lib/components/ui/card/index.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import { wsUrl } from '$lib/api.ts';
	import { session, syncSession } from '$lib/session.svelte.ts';
	import { authFrame, closeFrame, decodeTerminalFrame, inputFrame, KEY_BAR, openFrame, resizeFrame } from '$lib/frames.ts';
	import { CircleExclamationPoint, Square, Terminal as TerminalIcon } from '@lucide/svelte';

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
		syncSession();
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
		return {
			cols: Math.max(20, Math.min(300, Math.floor(box.clientWidth / 7.3) || 80)),
			rows: Math.max(5, Math.min(200, Math.floor(box.clientHeight / 16) || 24))
		};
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
				watchResize();
			} else if (frame.type === 'output') {
				output = (output + frame.data).slice(-262144);
			} else if (frame.type === 'gap') {
				output = (output + `\n[gap: ${frame.dropped_bytes} bytes dropped]\n`).slice(-262144);
			} else if (frame.type === 'exited') {
				status = 'ended';
				endReason = `${frame.reason} (code ${frame.code === null ? 'none' : String(frame.code)})`;
			} else if (frame.type === 'error') {
				errorCode = frame.code ?? 'error';
				errorText = frame.message ?? 'The agent refused this terminal.';
				status = 'error';
			}
		};
		ws.onclose = () => {
			if (socket !== ws) return;
			if (intentionalClose) { status = 'ended'; if (!endReason) endReason = 'closed_by_user'; return; }
			if (status === 'live' || status === 'connecting') status = sessionId && !endReason ? 'disconnected' : 'ended';
		};
		ws.onerror = () => { try { ws.close(); } catch { /* noop */ } };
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
</script>

<div class="space-y-4">
	<Card.Root>
		<Card.Header>
			<div class="flex flex-wrap items-center justify-between gap-2">
				<div>
					<Card.Title>Terminal</Card.Title>
					<Card.Description>Login shell on the laptop over /ws/terminal. Typed content is never stored by this app.</Card.Description>
				</div>
				<Badge variant={status === 'live' ? 'default' : status === 'error' ? 'destructive' : 'outline'}>{status}</Badge>
			</div>
		</Card.Header>
		<Card.Content class="space-y-3">
			{#if !session.token}
				<Alert.Root><TerminalIcon class="size-4" /><Alert.Title>Unpaired</Alert.Title><Alert.Description>Pair this desktop before opening a terminal.</Alert.Description></Alert.Root>
			{:else}
				<div class="flex flex-wrap items-center gap-2">
					{#if status === 'live'}
						<Button size="sm" variant="destructive" onclick={closeSession}><Square class="size-3.5" aria-hidden="true" /> Close session</Button>
					{:else if status === 'disconnected' && sessionId}
						<Button size="sm" onclick={() => connect(true)}>Reattach</Button>
					{:else}
						<Button size="sm" onclick={() => connect(false)} disabled={status === 'connecting'}>{status === 'connecting' ? 'Connecting…' : 'Open shell'}</Button>
					{/if}
					{#if sessionId}<span class="font-mono text-xs text-muted-foreground">session {sessionId.slice(0, 10)}</span>{/if}
					{#if endReason}<span class="font-mono text-xs text-muted-foreground">ended: {endReason}</span>{/if}
				</div>
				{#if errorText}<Alert.Root variant="destructive"><CircleExclamationPoint class="size-4" /><Alert.Title>{errorCode ?? 'terminal_error'}</Alert.Title><Alert.Description>{errorText}</Alert.Description></Alert.Root>{/if}
			{/if}

			<div bind:this={box} class="overflow-hidden rounded-md border border-border bg-background">
				<pre bind:this={pre} class="h-105 overflow-auto p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground" aria-label="Terminal output">{output || (status === 'live' ? '' : 'No terminal output. Open a shell to start.')}</pre>
			</div>

			<div class="flex gap-2">
				<Label for="terminal-input" class="sr-only">Command input</Label>
				<Input id="terminal-input" bind:value={line} onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); sendLine(); } }} disabled={status !== 'live'} placeholder={status === 'live' ? 'Type a command and press Enter' : 'Open a shell first'} autocomplete="off" spellcheck="false" class="font-mono text-xs" />
				<Button onclick={sendLine} disabled={status !== 'live' || !line}>Send</Button>
			</div>
			<div class="flex flex-wrap gap-1.5">
				{#each KEY_BAR as key (key.label)}
					<Button size="sm" variant="outline" onclick={() => sendData(key.data)} disabled={status !== 'live'}>{key.label}</Button>
				{/each}
			</div>
			<p class="text-xs text-muted-foreground">Passwords belong only at a sudo prompt inside this terminal. This app never asks for your password.</p>
		</Card.Content>
	</Card.Root>
</div>
