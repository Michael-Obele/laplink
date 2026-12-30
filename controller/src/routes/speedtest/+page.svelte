<script lang="ts">
	import { onMount } from 'svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { apiRequest, errorMessage } from '#lib/api.ts';
	import { formatClock } from '#lib/format.ts';
	import { loadSpeedtest, saveSpeedtest } from '#lib/db.ts';
	import { hydrateSession, session } from '#lib/session.svelte.ts';
	import type { SpeedtestResult } from '#lib/types.ts';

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

	async function refreshLast(silent = false): Promise<boolean> {
		const result = await apiRequest<SpeedtestResult>('/speedtest', { token: session.token });
		if (result.ok && result.data) {
			last = result.data;
			prevFinished = result.data.finished_at;
			await saveSpeedtest(result.data);
			return true;
		}
		if (result.code === 'speedtest_no_result') {
			if (!silent) notice = 'No speed test has completed yet.';
			return false;
		}
		if (!silent) errorText = errorMessage(result.code, result.message);
		return false;
	}

	function pollForResult(): void {
		stopPoll();
		const deadline = Date.now() + 135_000;
		pollTimer = setInterval(() => {
			void (async () => {
				const result = await apiRequest<SpeedtestResult>('/speedtest', { token: session.token });
				if (result.ok && result.data && result.data.finished_at !== prevFinished) {
					last = result.data;
					prevFinished = result.data.finished_at;
					await saveSpeedtest(result.data);
					running = false;
					stopPoll();
					notice = result.data.error ? 'Run finished with error: ' + result.data.error : 'Run finished.';
				} else if (Date.now() > deadline) {
					running = false;
					stopPoll();
					notice = 'No new result after 135 seconds. Use Refresh last result to check again.';
				}
			})();
		}, 2000);
	}

	async function run(): Promise<void> {
		errorText = '';
		notice = '';
		unavailable = '';
		const result = await apiRequest<{ started: boolean }>('/speedtest', { method: 'POST', token: session.token });
		if (result.ok) {
			running = true;
			startedAt = Date.now();
			notice = 'Speed test started on the laptop. The result arrives here and is stored on the laptop.';
			pollForResult();
			return;
		}
		if (result.code === 'speedtest_busy') {
			running = true;
			startedAt = Date.now();
			notice = 'A speed test is already running on the laptop. Waiting for its result.';
			pollForResult();
			return;
		}
		if (result.code === 'speedtest_unavailable') {
			unavailable = errorMessage(result.code, result.message);
			return;
		}
		errorText = errorMessage(result.code, result.message);
	}

	onMount(() => {
		const ticker = setInterval(() => { clock = Date.now(); }, 1000);
		void (async () => {
			await hydrateSession();
			last = await loadSpeedtest();
			if (last) prevFinished = last.finished_at;
			await refreshLast(true);
		})();
		return () => { clearInterval(ticker); stopPoll(); };
	});

	const elapsed = $derived(startedAt ? Math.max(0, Math.floor((clock - startedAt) / 1000)) : 0);
	const hasControl = $derived(session.scopes.includes('control'));

	function numberOrReason(value: number | null, unit: string): string {
		if (value === null || value === undefined) return 'unavailable: ' + (last?.error ?? 'no value in last result');
		return value.toFixed(1) + ' ' + unit;
	}
</script>

<div class="space-y-3">
	<Card.Root>
		<Card.Header>
			<div>
				<Card.Title>Speed test</Card.Title>
				<Card.Description>Runs the speedtest program on the laptop. One run at a time; the agent enforces a 120 second watchdog.</Card.Description>
			</div>
			<Badge variant={running ? 'secondary' : unavailable ? 'destructive' : 'outline'}>{running ? 'running ' + elapsed + 's' : 'idle'}</Badge>
		</Card.Header>
		<Card.Content class="space-y-3 text-sm">
			{#if running}
				<p class="text-xs text-slate-300">Running for {elapsed}s. The button stays busy until the agent stores the result row.</p>
			{/if}
			{#if unavailable}
				<p class="rounded-md border border-red-900 bg-red-950/30 p-2 text-xs text-red-200">unavailable: {unavailable} Passive network rates still stream on the dashboard.</p>
			{/if}
			{#if errorText}<p class="rounded-md border border-red-900 bg-red-950/30 p-2 text-xs text-red-200">{errorText}</p>{/if}
			{#if notice}<p class="rounded-md border border-slate-700 bg-slate-950/60 p-2 text-xs text-slate-200">{notice}</p>{/if}
			{#if !hasControl}
				<p class="text-[11px] text-amber-300">No recorded control scope on this device. POST /speedtest needs control; the agent decides.</p>
			{/if}

			<div class="grid grid-cols-3 gap-2">
				<div class="rounded-lg border border-slate-800 bg-slate-950/50 p-2.5">
					<p class="text-[11px] text-slate-500">Download</p>
					<p class="font-mono text-sm tabular-nums text-slate-100">{numberOrReason(last?.download_mbps ?? null, 'Mb/s')}</p>
				</div>
				<div class="rounded-lg border border-slate-800 bg-slate-950/50 p-2.5">
					<p class="text-[11px] text-slate-500">Upload</p>
					<p class="font-mono text-sm tabular-nums text-slate-100">{numberOrReason(last?.upload_mbps ?? null, 'Mb/s')}</p>
				</div>
				<div class="rounded-lg border border-slate-800 bg-slate-950/50 p-2.5">
					<p class="text-[11px] text-slate-500">Ping</p>
					<p class="font-mono text-sm tabular-nums text-slate-100">{numberOrReason(last?.ping_ms ?? null, 'ms')}</p>
				</div>
			</div>

			{#if last}
				<p class="text-[11px] text-slate-500">
					Last result from {last.tool}, finished {formatClock(last.finished_at)}
					{#if last.error} with error {last.error}{/if}
				</p>
			{:else}
				<p class="text-[11px] text-slate-500">No last result stored in this browser or on the agent yet.</p>
			{/if}

			<div class="flex flex-wrap gap-2">
				<Button size="sm" onclick={run} disabled={running}>{running ? 'Running...' : 'Run speed test'}</Button>
				<Button size="sm" variant="outline" onclick={() => void refreshLast()}>Refresh last result</Button>
			</div>
			<p class="text-[10px] text-slate-500">There is no cancel endpoint on the agent; a running test ends by its own 120 second watchdog.</p>
		</Card.Content>
	</Card.Root>
</div>