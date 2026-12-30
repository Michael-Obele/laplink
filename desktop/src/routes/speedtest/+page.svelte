<script lang="ts">
	import { onMount } from 'svelte';
	import * as Alert from '$lib/components/ui/alert/index.js';
	import * as Card from '$lib/components/ui/card/index.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Spinner } from '$lib/components/ui/spinner/index.js';
	import { apiRequest, errorMessage } from '$lib/api.ts';
	import { session, syncSession } from '$lib/session.svelte.ts';
	import { formatClock } from '$lib/format.ts';
	import type { SpeedtestResult } from '$lib/types.ts';
	import { CircleCheck, CircleExclamationPoint, Gauge } from '@lucide/svelte';

	let running = $state(false);
	let startedAt = $state(0);
	let clock = $state(Date.now());
	let last = $state<SpeedtestResult | null>(null);
	let unavailable = $state('');
	let notice = $state('');
	let errorText = $state('');
	let prevFinished = $state(-1);
	let pollTimer: ReturnType<typeof setInterval> | null = null;

	function stopPoll(): void {
		if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
	}

	async function refreshLast(silent = false): Promise<void> {
		const result = await apiRequest<SpeedtestResult>('/speedtest');
		if (result.ok && result.data) {
			last = result.data;
			prevFinished = result.data.finished_at;
			return;
		}
		if (result.code === 'speedtest_no_result') {
			if (!silent) notice = 'No speed test has completed yet.';
			return;
		}
		if (!silent) errorText = errorMessage(result);
	}

	function pollForResult(): void {
		stopPoll();
		const deadline = Date.now() + 135_000;
		pollTimer = setInterval(() => {
			void (async () => {
				const result = await apiRequest<SpeedtestResult>('/speedtest');
				if (result.ok && result.data && result.data.finished_at !== prevFinished) {
					last = result.data;
					prevFinished = result.data.finished_at;
					running = false;
					stopPoll();
					notice = result.data.error ? `Run finished with error: ${result.data.error}` : 'Run finished.';
				} else if (Date.now() > deadline) {
					running = false;
					stopPoll();
					notice = 'No new result after 135 seconds. Use Refresh last result.';
				}
			})();
		}, 2000);
	}

	async function run(): Promise<void> {
		if (!hasControl) return;
		errorText = '';
		notice = '';
		unavailable = '';
		const result = await apiRequest<{ started: boolean }>('/speedtest', { method: 'POST' });
		if (result.ok || result.code === 'speedtest_busy') {
			running = true;
			startedAt = Date.now();
			notice = result.code === 'speedtest_busy' ? 'A test is already running. Waiting for the result.' : 'Speed test started on the laptop.';
			pollForResult();
			return;
		}
		if (result.code === 'speedtest_unavailable') {
			unavailable = errorMessage(result);
			return;
		}
		errorText = errorMessage(result);
	}

	onMount(() => {
		syncSession();
		const ticker = setInterval(() => { clock = Date.now(); }, 1000);
		void refreshLast(true);
		return () => { clearInterval(ticker); stopPoll(); };
	});

	const elapsed = $derived(startedAt ? Math.max(0, Math.floor((clock - startedAt) / 1000)) : 0);
	const hasControl = $derived(session.scopes.includes('control'));

	function reading(value: number | null | undefined, unit: string): string {
		return value === null || value === undefined ? 'unavailable' : `${value.toFixed(1)} ${unit}`;
	}
</script>

<div class="space-y-4">
	<Card.Root>
		<Card.Header>
			<div class="flex items-center justify-between gap-2">
				<div>
					<Card.Title>Speed test</Card.Title>
					<Card.Description>Runs the installed speedtest program on the laptop. One run at a time; 120 second watchdog.</Card.Description>
				</div>
				<Badge variant={running ? 'default' : unavailable ? 'destructive' : 'outline'}>{running ? `running ${elapsed}s` : 'idle'}</Badge>
			</div>
		</Card.Header>
		<Card.Content class="space-y-4">
			{#if running}
				<Alert.Root><Spinner /><Alert.Title>Measuring…</Alert.Title><Alert.Description>Running for {elapsed}s. The button stays busy until the agent stores the result row.</Alert.Description></Alert.Root>
			{/if}
			{#if unavailable}<Alert.Root variant="destructive"><CircleExclamationPoint class="size-4" /><Alert.Title>Unavailable</Alert.Title><Alert.Description>{unavailable} Passive network rates still stream on the dashboard.</Alert.Description></Alert.Root>{/if}
			{#if errorText}<Alert.Root variant="destructive"><CircleExclamationPoint class="size-4" /><Alert.Title>Request failed</Alert.Title><Alert.Description>{errorText}</Alert.Description></Alert.Root>{/if}
			{#if notice}<Alert.Root><CircleCheck class="size-4" /><Alert.Title>Status</Alert.Title><Alert.Description>{notice}</Alert.Description></Alert.Root>{/if}
			{#if !hasControl}<p class="text-xs text-muted-foreground">No recorded control scope. Pair with control scope at the laptop terminal to enable running a speed test.</p>{/if}

			<div class="grid gap-3 sm:grid-cols-3">
				<div class="rounded-md border border-border bg-background p-4">
					<p class="font-mono text-xs uppercase tracking-widest text-muted-foreground">Download</p>
					<p class="mt-1 font-mono text-2xl tabular-nums">{reading(last?.download_mbps, 'Mb/s')}</p>
				</div>
				<div class="rounded-md border border-border bg-background p-4">
					<p class="font-mono text-xs uppercase tracking-widest text-muted-foreground">Upload</p>
					<p class="mt-1 font-mono text-2xl tabular-nums">{reading(last?.upload_mbps, 'Mb/s')}</p>
				</div>
				<div class="rounded-md border border-border bg-background p-4">
					<p class="font-mono text-xs uppercase tracking-widest text-muted-foreground">Ping</p>
					<p class="mt-1 font-mono text-2xl tabular-nums">{reading(last?.ping_ms, 'ms')}</p>
				</div>
			</div>

			{#if last}
				<p class="text-xs text-muted-foreground">Last result from {last.tool}, finished {formatClock(last.finished_at)}{#if last.error} with error {last.error}{/if}</p>
			{:else}
				<p class="text-sm text-muted-foreground">No result stored on the laptop yet. Run a test to record one.</p>
			{/if}

			<div class="flex flex-wrap gap-2">
				<Button onclick={() => void run()} disabled={running || !hasControl}><Gauge class="size-4" aria-hidden="true" /> {running ? 'Running…' : 'Run speed test'}</Button>
				<Button variant="outline" onclick={() => void refreshLast()}>Refresh last result</Button>
			</div>
			<p class="text-xs text-muted-foreground">There is no cancel endpoint; a running test ends by its own 120 second watchdog.</p>
		</Card.Content>
	</Card.Root>
</div>
