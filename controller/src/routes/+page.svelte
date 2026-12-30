<script lang="ts">
	import { onMount } from 'svelte';
	import Sparkline from '#lib/components/Sparkline.svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { authFrame } from '#lib/frames.ts';
	import { wsUrl } from '#lib/api.ts';
	import { parseStatus } from '#lib/validation.ts';
	import { appendSamples, loadSamples, loadSnapshot, saveSnapshot, saveSpeedtest } from '#lib/db.ts';
	import { cacheFromRing, emptyCache, formatAge, learnOffset, mergeSamples, sampleAge, series, type SampleCache } from '#lib/sample-store.ts';
	import { formatBytes, formatClock, formatDuration, formatPercent, formatRate, reasonText, valueOrReason } from '#lib/format.ts';
	import { hydrateSession, session } from '#lib/session.svelte.ts';
	import { chargingLabel, nextLowBatteryDecision, notifyLowLaptopBattery, readPhoneInfo, subscribePhoneInfo, type PhoneInfo } from '#lib/phone.ts';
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
			if (offset === 0) offset = learnOffset(next, Date.now());
			cache = mergeSamples(cache, [next]);
			sample = next;
			cachedSnapshot = next;
			attempt = 0;
			connection = 'live';
			session.connection = 'live';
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
			if (retryTimer) clearTimeout(retryTimer);
			socket?.close();
		};
	});

	const shown = $derived(sample ?? cachedSnapshot);
	const age = $derived(shown ? sampleAge(shown, clock, offset) : null);
	const retrySeconds = $derived(Math.max(0, Math.ceil((retryAt - clock) / 1000)));
	const cpuSeries = $derived(series(cache.samples, (s) => s.cpu.percent));
	const downSeries = $derived(series(cache.samples, (s) => s.network.find((n) => n.name === s.default_route)?.down_bytes_per_second ?? null));
	const upSeries = $derived(series(cache.samples, (s) => s.network.find((n) => n.name === s.default_route)?.up_bytes_per_second ?? null));
	const memSeries = $derived(series(cache.samples, (s) => s.memory.used_percent));
	const headlineNet = $derived(shown?.network.find((n) => n.name === shown.default_route) ?? shown?.network.find((n) => n.name !== 'lo'));
</script>

{#if !session.token}
	<Card.Root>
		<Card.Header><Card.Title>No device token yet</Card.Title></Card.Header>
		<Card.Content class="space-y-2 text-sm text-slate-300">
			<p>Pair this browser with the laptop agent to see live metrics.</p>
			<Button href="/pair" size="sm">Open pairing</Button>
		</Card.Content>
	</Card.Root>
{:else}
	<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
		<!-- Battery is always the first card and stays above the fold on a phone. -->
		<Card.Root class="sm:col-span-2 lg:col-span-2 border-sky-900/60 bg-gradient-to-br from-sky-950/40 to-slate-900/70">
			<Card.Header>
				<div>
					<Card.Title>Laptop battery</Card.Title>
					<Card.Description>Primary power reading, refreshed every 5 seconds</Card.Description>
				</div>
				<Badge variant={shown?.battery.plugged ? 'default' : 'outline'}>
					{valueOrReason(shown?.battery.state, shown?.battery.reasons, 'state')}
				</Badge>
			</Card.Header>
			<Card.Content>
				<p class="font-mono text-5xl font-semibold tabular-nums tracking-tight text-sky-100">
					{valueOrReason(shown?.battery.percent, shown?.battery.reasons, 'percent', (n) => `${Math.round(n)}%`)}
				</p>
				<div class="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
					<p><span class="text-slate-500">Empty in</span> {valueOrReason(shown?.battery.seconds_to_empty, shown?.battery.reasons, 'seconds_to_empty', formatDuration)}</p>
					<p><span class="text-slate-500">Full in</span> {valueOrReason(shown?.battery.seconds_to_full, shown?.battery.reasons, 'seconds_to_full', formatDuration)}</p>
					<p><span class="text-slate-500">Health</span> {valueOrReason(shown?.battery.health_percent, shown?.battery.reasons, 'health_percent', formatPercent)}</p>
					<p><span class="text-slate-500">Cycles</span> {valueOrReason(shown?.battery.cycles, shown?.battery.reasons, 'cycles', (n) => String(Math.round(n)))}</p>
				</div>
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header><Card.Title>Phone</Card.Title><Card.Description>Read on this device only</Card.Description></Card.Header>
			<Card.Content class="text-xs text-slate-300">
				{#if phone?.reason}
					<p class="text-amber-300">unavailable: {phone.reason}</p>
				{:else if phone}
					<p class="font-mono text-2xl tabular-nums text-slate-50">{formatPercent(phone.percent)}</p>
					<p class="mt-1 text-slate-400">{chargingLabel(phone.charging)}</p>
					<p class="mt-1 text-slate-400">{phone.model ?? phone.platform ?? 'unknown model'}</p>
				{:else}
					<p class="text-slate-500">Reading phone state.</p>
				{/if}
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header><Card.Title>Agent</Card.Title><Card.Description>Laptop service state</Card.Description></Card.Header>
			<Card.Content class="space-y-1 text-xs text-slate-300">
				<p><span class="text-slate-500">Version</span> {shown?.agent.version ?? 'unknown'}</p>
				<p><span class="text-slate-500">Uptime</span> {formatDuration(shown?.agent.uptime_seconds)}</p>
				<p><span class="text-slate-500">Inhibitor</span> {shown?.agent.inhibitor ? (shown.agent.inhibitor.active ? 'active' : shown.agent.inhibitor.enabled ? 'enabled, not active' : `disabled: ${shown.agent.inhibitor.reason ?? 'off'}`) : 'not reported'}</p>
				<p><span class="text-slate-500">SFTP</span> {shown?.sftp?.state ?? shown?.agent.sftp?.state ?? 'not reported'}</p>
			</Card.Content>
		</Card.Root>
	</div>

	{#if connection !== 'live'}
		<Card.Root class="mt-3 border-amber-900/60 bg-amber-950/20">
			<Card.Content class="flex flex-wrap items-center justify-between gap-2 text-xs text-amber-200">
				<span>
					{#if shown}
						Offline snapshot from {formatClock(shown.ts)} ({formatAge(age ?? 0)}). Cached from up to 300 samples.
					{:else}
						No cached snapshot yet. The laptop has not answered this session.
					{/if}
				</span>
				<span class="font-mono">
					{connection === 'connecting' ? 'Connecting...' : connection === 'offline' ? 'Not paired' : `Next retry in ${retrySeconds}s`}
				</span>
			</Card.Content>
		</Card.Root>
	{/if}

	{#if lastEvent}
		<Card.Root class="mt-3 border-sky-900/60">
			<Card.Content class="text-xs text-slate-300">
				Last speed test: {lastEvent.error ? `failed: ${lastEvent.error}` : `${lastEvent.download_mbps ?? '?'} down / ${lastEvent.upload_mbps ?? '?'} up Mbps, ping ${lastEvent.ping_ms ?? '?'} ms`}
			</Card.Content>
		</Card.Root>
	{/if}

	<div class="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
		<Sparkline label="CPU total" values={cpuSeries} note={reasonText(shown?.cpu.reasons.warming_up, 'No CPU rate yet.')} />
		<Sparkline label="Network down (default route)" values={downSeries} kind="rate" color="#4ade80" note={headlineNet?.reasons?.warming_up ? 'unavailable: warming_up' : 'No interface rate yet.'} />
		<Sparkline label="Network up (default route)" values={upSeries} kind="rate" color="#f472b6" note={headlineNet?.reasons?.warming_up ? 'unavailable: warming_up' : 'No interface rate yet.'} />
		<Sparkline label="Memory used" values={memSeries} color="#a78bfa" note={reasonText(shown?.memory?.reasons?.memory, 'No memory reading yet.')} />
	</div>

	<div class="mt-3 grid gap-3 lg:grid-cols-2">
		<Card.Root>
			<Card.Header><Card.Title>Load and processes</Card.Title><Card.Description>1 / 5 / 15 minute averages</Card.Description></Card.Header>
			<Card.Content class="space-y-3 text-xs">
				<div class="flex flex-wrap gap-x-5 gap-y-1 font-mono text-sm tabular-nums text-slate-100">
					<span>{valueOrReason(shown?.load.one, shown?.load.reasons, 'one', (n) => n.toFixed(2))}</span>
					<span>{valueOrReason(shown?.load.five, shown?.load.reasons, 'five', (n) => n.toFixed(2))}</span>
					<span>{valueOrReason(shown?.load.fifteen, shown?.load.reasons, 'fifteen', (n) => n.toFixed(2))}</span>
					<span class="text-slate-400">{valueOrReason(shown?.load.running, shown?.load.reasons, 'running')} / {valueOrReason(shown?.load.total, shown?.load.reasons, 'total')} tasks</span>
				</div>
				<div>
					<p class="mb-1 font-medium text-slate-400">Top by CPU {shown && shown.processes.age_seconds > 0 ? `(age ${shown.processes.age_seconds}s)` : ''}</p>
					{#each shown?.processes.top_cpu ?? [] as proc (proc.pid)}
						<div class="flex justify-between gap-2 border-b border-slate-800/70 py-0.5 font-mono">
							<span class="truncate text-slate-300">{proc.command} <span class="text-slate-600">#{proc.pid}</span></span>
							<span>{valueOrReason(proc.percent, undefined, 'percent', formatPercent)}</span>
						</div>
					{:else}
						<p class="text-slate-500">{reasonText(shown?.processes.reason, 'No process scan yet.')}</p>
					{/each}
				</div>
				<div>
					<p class="mb-1 font-medium text-slate-400">Top by memory</p>
					{#each shown?.processes.top_memory ?? [] as proc (proc.pid)}
						<div class="flex justify-between gap-2 border-b border-slate-800/70 py-0.5 font-mono">
							<span class="truncate text-slate-300">{proc.command} <span class="text-slate-600">#{proc.pid}</span></span>
							<span>{valueOrReason(proc.percent, undefined, 'percent', formatPercent)}</span>
						</div>
					{:else}
						<p class="text-slate-500">{reasonText(shown?.processes.reason, 'No process scan yet.')}</p>
					{/each}
				</div>
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header><Card.Title>Disks, temperatures and time</Card.Title></Card.Header>
			<Card.Content class="space-y-3 text-xs">
				<p><span class="text-slate-500">Uptime</span> {valueOrReason(shown?.uptime_seconds, undefined, 'uptime', formatDuration)} {shown?.uptime_reason ? `(${shown.uptime_reason})` : ''}</p>
				<p><span class="text-slate-500">Gateway</span> {valueOrReason(shown?.gateway_ms, undefined, 'gateway', (n) => `${n} ms`)} {shown?.gateway_reason ? `(${shown.gateway_reason})` : ''}</p>
				<div>
					<p class="mb-1 font-medium text-slate-400">Mounts</p>
					{#each shown?.disks ?? [] as disk (disk.mount)}
						<div class="flex justify-between gap-2 border-b border-slate-800/70 py-0.5">
							<span class="font-mono text-slate-300">{disk.mount}</span>
							<span>{valueOrReason(disk.used_percent, disk.reasons, 'used_percent', formatPercent)} · {valueOrReason(disk.free_bytes, disk.reasons, 'free_bytes', formatBytes)} free</span>
						</div>
					{:else}
						<p class="text-slate-500">No mounts reported.</p>
					{/each}
				</div>
				<div>
					<p class="mb-1 font-medium text-slate-400">Temperatures</p>
					{#each shown?.temperatures ?? [] as zone (zone.label)}
						<div class="flex justify-between border-b border-slate-800/70 py-0.5"><span class="text-slate-300">{zone.label}</span><span class="font-mono">{zone.celsius.toFixed(1)} C</span></div>
					{:else}
						<p class="text-slate-500">{reasonText(shown?.temperatures_reason, 'No thermal zones.')}</p>
					{/each}
				</div>
				<p class="text-slate-500">Last sample {formatClock(shown?.ts)} · {formatRate(headlineNet?.down_bytes_per_second)} down / {formatRate(headlineNet?.up_bytes_per_second)} up on {headlineNet?.name ?? 'no route'}</p>
			</Card.Content>
		</Card.Root>
	</div>
{/if}