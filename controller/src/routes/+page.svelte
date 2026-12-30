<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { Button, Card, Progress } from 'material/svelte';
	import Notice from '#lib/components/Notice.svelte';
	import Sparkline from '#lib/components/Sparkline.svelte';
	import { authFrame } from '#lib/frames.ts';
	import { apiRequest, errorMessage, wsUrl } from '#lib/api.ts';
	import { parseStatus } from '#lib/validation.ts';
	import { appendSamples, loadSamples, loadSnapshot, saveSnapshot, saveSpeedtest } from '#lib/db.ts';
	import { cacheFromRing, emptyCache, formatAge, learnOffset, mergeSamples, sampleAge, series, type SampleCache } from '#lib/sample-store.ts';
	import { formatBytes, formatClock, formatDuration, formatPercent, formatRate, reasonText, valueOrReason } from '#lib/format.ts';
	import { hydrateSession, session } from '#lib/session.svelte.ts';
	import { chargingLabel, nextLowBatteryDecision, notifyLowLaptopBattery, readPhoneInfo, subscribePhoneInfo, type PhoneInfo } from '#lib/phone.ts';
	import { icons } from '#lib/nav.ts';
	import type { StatusSample } from '#lib/types.ts';

	let cache = $state<SampleCache>(emptyCache());
	let sample = $state<StatusSample | null>(null);
	let cachedSnapshot = $state<StatusSample | null>(null);
	let connection = $state<'connecting' | 'live' | 'reconnecting' | 'offline'>('connecting');
	let retryAt = $state(0);
	let attempt = $state(0);
	let offset = $state(0);
	let clock = $state(Date.now());
	let phone = $state<PhoneInfo | null>(null);
	let lastEvent = $state<Record<string, unknown> | null>(null);
	// /ws/metrics broadcasts Sample objects, which carry agent.version and
	// agent.uptime_seconds but NOT inhibitor or sftp. Those are added only by
	// GET /status, so fetch and refresh them separately.
	let statusExtras = $state<{
		version: string | null;
		uptimeSeconds: number | null;
		inhibitor: StatusSample['agent']['inhibitor'] | null;
		sftp: StatusSample['sftp'] | null;
		error: string;
	}>({ version: null, uptimeSeconds: null, inhibitor: null, sftp: null, error: '' });

	let socket: WebSocket | null = null;
	let retryTimer: ReturnType<typeof setTimeout> | null = null;
	let stopped = false;
	let lowBatteryNotified = false;
	let unsubscribePhone: (() => void) | null = null;

	function scheduleRetry(): void {
		attempt += 1;
		const delay = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
		retryAt = Date.now() + delay;
		connection = 'reconnecting';
		session.connection = 'reconnecting';
		retryTimer = setTimeout(connect, delay);
	}

	async function loadStatus(): Promise<void> {
		if (stopped || !session.token) return;
		const result = await apiRequest<unknown>('/status', { token: session.token });
		if (!result.ok || !result.data) {
			statusExtras.error = errorMessage(result.code, result.message);
			return;
		}
		const parsed = parseStatus(result.data);
		if (!parsed.success) {
			statusExtras.error = 'status_invalid: ' + (parsed.issues[0]?.message ?? 'invalid agent status');
			return;
		}
		const body = parsed.output;
		statusExtras = {
			version: body.agent.version,
			uptimeSeconds: body.agent.uptime_seconds,
			inhibitor: body.agent.inhibitor ?? null,
			sftp: body.sftp ?? body.agent.sftp ?? null,
			error: ''
		};
	}

	function connect(): void {
		if (stopped || !session.token) {
			connection = 'offline';
			session.connection = 'offline';
			return;
		}
		connection = attempt === 0 ? 'connecting' : 'reconnecting';
		session.connection = connection;
		const ws = new WebSocket(wsUrl('/ws/metrics'));
		socket = ws;
		ws.onopen = () => ws.send(authFrame(session.token!));
		ws.onmessage = (event) => {
			let frame: unknown;
			try { frame = JSON.parse(String(event.data)); } catch { return; }
			if (frame && typeof frame === 'object' && (frame as Record<string, unknown>).type === 'event') {
				const record = frame as Record<string, unknown>;
				if (record.event === 'speedtest_result') {
					lastEvent = record;
					void saveSpeedtest({
						tool: String(record.tool ?? 'unknown'),
						download_mbps: typeof record.download_mbps === 'number' ? record.download_mbps : null,
						upload_mbps: typeof record.upload_mbps === 'number' ? record.upload_mbps : null,
						ping_ms: typeof record.ping_ms === 'number' ? record.ping_ms : null,
						started_at: Date.now(),
						finished_at: typeof record.finished_ts === 'number' ? record.finished_ts : Date.now(),
						error: typeof record.error === 'string' ? record.error : null
					});
				}
				return;
			}
			const parsed = parseStatus(frame);
			if (!parsed.success) return;
			const next = parsed.output as unknown as StatusSample;
			const wasLive = connection === 'live';
			if (offset === 0) offset = learnOffset(next, Date.now());
			cache = mergeSamples(cache, [next]);
			sample = next;
			cachedSnapshot = next;
			attempt = 0;
			connection = 'live';
			session.connection = 'live';
			// WS auth succeeded: GET /status is the only source of inhibitor and sftp.
			if (!wasLive) void loadStatus();
			void appendSamples([next]);
			void saveSnapshot(next);
			const decision = nextLowBatteryDecision(next.battery, lowBatteryNotified);
			lowBatteryNotified = decision.notified;
			if (decision.fire && next.battery.percent !== null) void notifyLowLaptopBattery(next.battery.percent);
		};
		ws.onclose = () => { if (!stopped) scheduleRetry(); };
		ws.onerror = () => ws.close();
	}

	onMount(() => {
		const ticker = setInterval(() => { clock = Date.now(); }, 1000);
		const statusTicker = setInterval(() => { if (!stopped && connection === 'live') void loadStatus(); }, 30_000);
		void (async () => {
			await hydrateSession();
			cachedSnapshot = await loadSnapshot();
			cache = cacheFromRing(await loadSamples());
			phone = await readPhoneInfo();
			unsubscribePhone = await subscribePhoneInfo((info) => { phone = info; });
			connect();
		})();
		return () => {
			stopped = true;
			unsubscribePhone?.();
			clearInterval(ticker);
			clearInterval(statusTicker);
			if (retryTimer) clearTimeout(retryTimer);
			socket?.close();
		};
	});

	const shown = $derived(sample ?? cachedSnapshot);
	const inhibitorState = $derived(statusExtras.inhibitor ?? shown?.agent.inhibitor ?? null);
	const sftpState = $derived(statusExtras.sftp ?? shown?.sftp ?? shown?.agent.sftp ?? null);
	const statusMissing = $derived(statusExtras.error ? `unavailable: ${statusExtras.error}` : 'not reported on the metrics stream');
	const age = $derived(shown ? sampleAge(shown, clock, offset) : null);
	const retrySeconds = $derived(Math.max(0, Math.ceil((retryAt - clock) / 1000)));
	const cpuSeries = $derived(series(cache.samples, (s) => s.cpu.percent));
	const downSeries = $derived(series(cache.samples, (s) => s.network.find((n) => n.name === s.default_route)?.down_bytes_per_second ?? null));
	const upSeries = $derived(series(cache.samples, (s) => s.network.find((n) => n.name === s.default_route)?.up_bytes_per_second ?? null));
	const memSeries = $derived(series(cache.samples, (s) => s.memory.used_percent));
	const headlineNet = $derived(shown?.network.find((n) => n.name === shown.default_route) ?? shown?.network.find((n) => n.name !== 'lo'));
</script>

{#if !session.token}
	<Card variant="filled" headline="Pair this device" subhead="No device token yet">
		<p class="text-body-large text-on-surface-variant">
			Pair this phone with the laptop agent to see live battery, network and thermal readings.
		</p>
		{#snippet actions()}
			<Button size="m" icon={icons.pair} onclick={() => goto('/pair')}>Open pairing</Button>
		{/snippet}
	</Card>
{:else}
	<div class="grid gap-4 sm:grid-cols-2">
		<!-- Battery is always the first card and stays above the fold on a phone. -->
		<Card variant="filled" headline="Laptop battery" class="sm:col-span-2">
			<div class="mb-4 flex flex-wrap items-center gap-2">
				<p class="text-body-medium text-on-surface-variant">Primary power reading, refreshed every second on the metrics stream</p>
				<span
					class="rounded-pill px-3 py-1 text-label-medium font-medium"
					class:bg-primary-container={shown?.battery.plugged}
					class:text-on-primary-container={shown?.battery.plugged}
					class:bg-surface-container-highest={!shown?.battery.plugged}
					class:text-on-surface-variant={!shown?.battery.plugged}
				>{valueOrReason(shown?.battery.state, shown?.battery.reasons, 'state')}</span>
			</div>
			{#if typeof shown?.battery.percent === 'number'}
				<p class="ll-tabular mtrl-display-medium text-on-surface-container-highest">{Math.round(shown.battery.percent)}%</p>
			{:else}
				<p class="mtrl-title-large text-on-surface-variant">
					{valueOrReason(shown?.battery.percent, shown?.battery.reasons, 'percent', (n) => `${Math.round(n)}%`)}
				</p>
			{/if}
			<div class="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
				<div>
					<p class="text-label-medium text-on-surface-variant">Empty in</p>
					<p class="ll-tabular text-body-large">{valueOrReason(shown?.battery.seconds_to_empty, shown?.battery.reasons, 'seconds_to_empty', formatDuration)}</p>
				</div>
				<div>
					<p class="text-label-medium text-on-surface-variant">Full in</p>
					<p class="ll-tabular text-body-large">{valueOrReason(shown?.battery.seconds_to_full, shown?.battery.reasons, 'seconds_to_full', formatDuration)}</p>
				</div>
				<div>
					<p class="text-label-medium text-on-surface-variant">Health</p>
					<p class="ll-tabular text-body-large">{valueOrReason(shown?.battery.health_percent, shown?.battery.reasons, 'health_percent', formatPercent)}</p>
				</div>
				<div>
					<p class="text-label-medium text-on-surface-variant">Cycles</p>
					<p class="ll-tabular text-body-large">{valueOrReason(shown?.battery.cycles, shown?.battery.reasons, 'cycles', (n) => String(Math.round(n)))}</p>
				</div>
			</div>
		</Card>

		<Card variant="outlined" headline="Phone" subhead="Read on this device only">
			{#if phone?.reason}
				<Notice tone="warning" message={`unavailable: ${phone.reason}`} />
			{:else if phone}
				<p class="ll-tabular mtrl-headline-small text-on-surface">{formatPercent(phone.percent)}</p>
				<p class="mt-2 text-body-large text-on-surface-variant">{chargingLabel(phone.charging)}</p>
				<p class="text-body-medium text-on-surface-variant">{phone.model ?? phone.platform ?? 'unknown model'}</p>
			{:else}
				<div class="flex items-center gap-2">
					<Progress variant="circular" indeterminate size={32} ariaLabel="Reading phone state" />
					<p class="text-body-large text-on-surface-variant">Reading phone state.</p>
				</div>
			{/if}
		</Card>

		<Card variant="outlined" headline="Agent" subhead="Laptop service state">
			<div class="space-y-2 text-body-large">
				<p><span class="text-on-surface-variant">Version</span> {statusExtras.version ?? shown?.agent.version ?? statusMissing}</p>
				<p><span class="text-on-surface-variant">Uptime</span> {formatDuration(statusExtras.uptimeSeconds ?? shown?.agent.uptime_seconds)}</p>
				<p>
					<span class="text-on-surface-variant">Inhibitor</span>
					{#if inhibitorState}
						{inhibitorState.active ? 'active' : inhibitorState.enabled ? 'enabled, not active' : `disabled: ${inhibitorState.reason ?? 'off'}`}
					{:else}{statusMissing}{/if}
				</p>
				<p><span class="text-on-surface-variant">SFTP</span> {sftpState?.state ?? statusMissing}</p>
			</div>
		</Card>
	</div>

	{#if connection !== 'live'}
		<div class="mt-4 space-y-2">
			<Notice
				tone="warning"
				label={connection === 'connecting' ? 'Connecting' : connection === 'offline' ? 'Not paired' : `Next retry in ${retrySeconds}s`}
				message={shown
					? `Offline snapshot from ${formatClock(shown.ts)} (${formatAge(age ?? 0)}). Cached from up to 300 samples.`
					: 'No cached snapshot yet. The laptop has not answered this session.'}
			/>
			{#if connection === 'connecting' || connection === 'reconnecting'}
				<Progress indeterminate ariaLabel="Connecting to laptop agent" />
			{/if}
		</div>
	{/if}

	{#if lastEvent}
		<div class="mt-4">
			<Notice
				tone={lastEvent.error ? 'error' : 'success'}
				label="Last speed test"
				message={lastEvent.error ? `failed: ${lastEvent.error}` : `${lastEvent.download_mbps ?? '?'} down / ${lastEvent.upload_mbps ?? '?'} up Mbps, ping ${lastEvent.ping_ms ?? '?'} ms`}
			/>
		</div>
	{/if}

	<div class="mt-4 grid gap-2 sm:grid-cols-2">
		<Sparkline label="CPU total" values={cpuSeries} note={reasonText(shown?.cpu.reasons.warming_up, 'No CPU rate yet.')} />
		<Sparkline label="Network down (default route)" values={downSeries} kind="rate" tone="success" note={headlineNet?.reasons?.warming_up ? 'unavailable: warming_up' : 'No interface rate yet.'} />
		<Sparkline label="Network up (default route)" values={upSeries} kind="rate" tone="tertiary" note={headlineNet?.reasons?.warming_up ? 'unavailable: warming_up' : 'No interface rate yet.'} />
		<Sparkline label="Memory used" values={memSeries} tone="secondary" note={reasonText(shown?.memory?.reasons?.memory, 'No memory reading yet.')} />
	</div>

	<div class="mt-4 grid gap-4">
		<Card variant="outlined" headline="Load and processes" subhead="1 / 5 / 15 minute averages">
			<div class="ll-tabular flex flex-wrap gap-x-6 gap-y-2 font-mono text-body-large">
				<span>{valueOrReason(shown?.load.one, shown?.load.reasons, 'one', (n) => n.toFixed(2))}</span>
				<span>{valueOrReason(shown?.load.five, shown?.load.reasons, 'five', (n) => n.toFixed(2))}</span>
				<span>{valueOrReason(shown?.load.fifteen, shown?.load.reasons, 'fifteen', (n) => n.toFixed(2))}</span>
				<span class="text-on-surface-variant">{valueOrReason(shown?.load.running, shown?.load.reasons, 'running')} / {valueOrReason(shown?.load.total, shown?.load.reasons, 'total')} tasks</span>
			</div>
			<div class="mt-4">
				<p class="text-label-large text-on-surface-variant">Top by CPU {shown && shown.processes.age_seconds > 0 ? `(age ${shown.processes.age_seconds}s)` : ''}</p>
				{#each shown?.processes.top_cpu ?? [] as proc (proc.pid)}
					<div class="flex justify-between gap-2 border-b border-outline-variant py-2 font-mono text-body-medium">
						<span class="truncate">{proc.command} <span class="text-on-surface-variant">#{proc.pid}</span></span>
						<span class="ll-tabular">{valueOrReason(proc.percent, undefined, 'percent', formatPercent)}</span>
					</div>
				{:else}
					<p class="pt-2 text-body-medium text-on-surface-variant">{reasonText(shown?.processes.reason, 'No process scan yet.')}</p>
				{/each}
			</div>
			<div class="mt-4">
				<p class="text-label-large text-on-surface-variant">Top by memory</p>
				{#each shown?.processes.top_memory ?? [] as proc (proc.pid)}
					<div class="flex justify-between gap-2 border-b border-outline-variant py-2 font-mono text-body-medium">
						<span class="truncate">{proc.command} <span class="text-on-surface-variant">#{proc.pid}</span></span>
						<span class="ll-tabular">{valueOrReason(proc.percent, undefined, 'percent', formatPercent)}</span>
					</div>
				{:else}
					<p class="pt-2 text-body-medium text-on-surface-variant">{reasonText(shown?.processes.reason, 'No process scan yet.')}</p>
				{/each}
			</div>
		</Card>

		<Card variant="outlined" headline="Disks, temperatures and time">
			<div class="space-y-2 text-body-large">
				<p><span class="text-on-surface-variant">Uptime</span> {valueOrReason(shown?.uptime_seconds, undefined, 'uptime', formatDuration)} {shown?.uptime_reason ? `(${shown.uptime_reason})` : ''}</p>
				<p><span class="text-on-surface-variant">Gateway</span> {valueOrReason(shown?.gateway_ms, undefined, 'gateway', (n) => `${n} ms`)} {shown?.gateway_reason ? `(${shown.gateway_reason})` : ''}</p>
			</div>
			<div class="mt-4">
				<p class="text-label-large text-on-surface-variant">Mounts</p>
				{#each shown?.disks ?? [] as disk (disk.mount)}
					<div class="flex justify-between gap-2 border-b border-outline-variant py-2 text-body-medium">
						<span class="font-mono">{disk.mount}</span>
						<span class="ll-tabular">{valueOrReason(disk.used_percent, disk.reasons, 'used_percent', formatPercent)} · {valueOrReason(disk.free_bytes, disk.reasons, 'free_bytes', formatBytes)} free</span>
					</div>
				{:else}
					<p class="pt-2 text-body-medium text-on-surface-variant">No mounts reported.</p>
				{/each}
			</div>
			<div class="mt-4">
				<p class="text-label-large text-on-surface-variant">Temperatures</p>
				{#each shown?.temperatures ?? [] as zone (zone.label)}
					<div class="flex justify-between border-b border-outline-variant py-2 text-body-medium"><span>{zone.label}</span><span class="ll-tabular font-mono">{zone.celsius.toFixed(1)} C</span></div>
				{:else}
					<p class="pt-2 text-body-medium text-on-surface-variant">{reasonText(shown?.temperatures_reason, 'No thermal zones.')}</p>
				{/each}
			</div>
			<p class="mt-4 text-body-medium text-on-surface-variant">Last sample {formatClock(shown?.ts)} · {formatRate(headlineNet?.down_bytes_per_second)} down / {formatRate(headlineNet?.up_bytes_per_second)} up on {headlineNet?.name ?? 'no route'}</p>
		</Card>
	</div>
{/if}
