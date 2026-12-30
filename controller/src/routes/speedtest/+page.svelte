<script lang="ts">
	import { onMount } from 'svelte';
	import { Button, Card, Progress, Snackbar } from 'material/svelte';
	import Notice from '#lib/components/Notice.svelte';
	import { apiRequest, errorMessage } from '#lib/api.ts';
	import { formatClock } from '#lib/format.ts';
	import { loadSpeedtest, saveSpeedtest } from '#lib/db.ts';
	import { hydrateSession, session } from '#lib/session.svelte.ts';
	import { icons } from '#lib/nav.ts';
	import type { SpeedtestResult } from '#lib/types.ts';

	let running = $state(false);
	let startedAt = $state(0);
	let clock = $state(Date.now());
	let last = $state<SpeedtestResult | null>(null);
	let unavailable = $state('');
	let notice = $state('');
	let noticeOpen = $state(false);
	let errorText = $state('');
	let prevFinished = $state(-1);
	let pollTimer: ReturnType<typeof setInterval> | null = null;

	function tell(message: string): void {
		notice = message;
		noticeOpen = true;
	}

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
			if (!silent) tell('No speed test has completed yet.');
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
					tell(result.data.error ? 'Run finished with error: ' + result.data.error : 'Run finished.');
				} else if (Date.now() > deadline) {
					running = false;
					stopPoll();
					tell('No new result after 135 seconds. Use Refresh last result to check again.');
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
			tell('Speed test started on the laptop. The result arrives here and is stored on the laptop.');
			pollForResult();
			return;
		}
		if (result.code === 'speedtest_busy') {
			running = true;
			startedAt = Date.now();
			tell('A speed test is already running on the laptop. Waiting for its result.');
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
			const cached = await loadSpeedtest();
			last = cached && typeof cached.finished_at === 'number' ? cached : null;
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

<Card variant="filled" headline="Speed test">
	{#snippet headerAction()}
		<span
			class="rounded-pill px-3 py-1 text-label-medium font-medium"
			class:bg-primary-container={running}
			class:text-on-primary-container={running}
			class:bg-error-container={!running && Boolean(unavailable)}
			class:text-on-error-container={!running && Boolean(unavailable)}
			class:bg-surface-container-highest={!running && !unavailable}
			class:text-on-surface-variant={!running && !unavailable}
		>{running ? `running ${elapsed}s` : 'idle'}</span>
	{/snippet}

	<p class="mb-4 text-body-medium text-on-surface-variant">Runs the speedtest program on the laptop. One run at a time; the agent enforces a 120 second watchdog.</p>
	{#if running}
		<div class="space-y-2">
			<p class="text-body-large text-on-surface">Running for {elapsed}s. The button stays busy until the agent stores the result row.</p>
			<Progress indeterminate ariaLabel="Speed test running" />
		</div>
	{/if}
	{#if unavailable}
		<div class="mt-4"><Notice tone="error" label="Unavailable" message={`${unavailable} Passive network rates still stream on the dashboard.`} /></div>
	{/if}
	{#if errorText}<div class="mt-4"><Notice tone="error" message={errorText} /></div>{/if}
	{#if !hasControl}
		<div class="mt-4"><Notice tone="warning" message="No recorded control scope on this device. POST /speedtest needs control; the agent decides." /></div>
	{/if}

	<div class="mt-4 grid gap-2 sm:grid-cols-3">
		<div class="rounded-tile bg-surface-container-highest p-4">
			<p class="text-label-medium text-on-surface-variant">Download</p>
			<p class="ll-tabular mt-1 break-words font-mono text-title-medium">{numberOrReason(last?.download_mbps ?? null, 'Mb/s')}</p>
		</div>
		<div class="rounded-tile bg-surface-container-highest p-4">
			<p class="text-label-medium text-on-surface-variant">Upload</p>
			<p class="ll-tabular mt-1 break-words font-mono text-title-medium">{numberOrReason(last?.upload_mbps ?? null, 'Mb/s')}</p>
		</div>
		<div class="rounded-tile bg-surface-container-highest p-4">
			<p class="text-label-medium text-on-surface-variant">Ping</p>
			<p class="ll-tabular mt-1 break-words font-mono text-title-medium">{numberOrReason(last?.ping_ms ?? null, 'ms')}</p>
		</div>
	</div>

	{#if last}
		<p class="mt-4 text-body-medium text-on-surface-variant">
			Last result from {last.tool}, finished {formatClock(last.finished_at)}
			{#if last.error} with error {last.error}{/if}
		</p>
	{:else}
		<div class="mt-4"><Notice tone="info" message="No last result stored in this browser or on the agent yet." /></div>
	{/if}

	{#snippet actions()}
		<Button size="m" icon={icons.speed} loading={running} disabled={running} onclick={run}>
			{running ? 'Running...' : 'Run speed test'}
		</Button>
		<Button variant="outlined" size="m" icon={icons.refresh} onclick={() => void refreshLast()}>Refresh last result</Button>
	{/snippet}
</Card>

<p class="mt-4 text-body-medium text-on-surface-variant">
	There is no cancel endpoint on the agent; a running test ends by its own 120 second watchdog.
</p>

<Snackbar open={noticeOpen} onclose={() => (noticeOpen = false)} message={notice} duration="long" dismissible />
