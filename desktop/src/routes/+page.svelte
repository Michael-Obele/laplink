<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import * as Card from '$lib/components/ui/card/index.js';
	import * as Alert from '$lib/components/ui/alert/index.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Progress } from '$lib/components/ui/progress/index.js';
	import { Skeleton } from '$lib/components/ui/skeleton/index.js';
	import { Separator } from '$lib/components/ui/separator/index.js';
	import Sparkline from '$lib/components/Sparkline.svelte';
	import { apiRequest, errorMessage, wsUrl } from '$lib/api.ts';
	import { session, syncSession } from '$lib/session.svelte.ts';
	import { formatAge, formatBytes, formatClock, formatDuration, formatPercent, formatRate } from '$lib/format.ts';
	import type { Sample, StatusSample } from '$lib/types.ts';
	import { Activity, CircleExclamationPoint, Link, RefreshCw } from '@lucide/svelte';

	const RETRY_DELAYS = [2000, 5000, 10000];

	let loading = $state(true);
	let errorText = $state('');
	let sample = $state<StatusSample | null>(null);
	let history = $state<Sample[]>([]);
	// /ws/metrics broadcasts Sample objects, which do not carry inhibitor or
	// sftp. Refresh those from GET /status on connect and while live.
	let statusExtras = $state<{
		inhibitor: StatusSample['agent']['inhibitor'] | null;
		sftp: StatusSample['sftp'] | null;
	}>({ inhibitor: null, sftp: null });
	let clock = $state(Date.now());
	let socket: WebSocket | null = null;
	let retryTimer: ReturnType<typeof setTimeout> | null = null;
	let attempt = 0;
	let stopped = false;

	function detachSocket(): void {
		if (!socket) return;
		const ws = socket;
		socket = null;
		ws.onopen = null;
		ws.onmessage = null;
		ws.onclose = null;
		ws.onerror = null;
		try { ws.close(); } catch { /* already closed */ }
	}

	onMount(() => {
		syncSession();
		const ticker = setInterval(() => { clock = Date.now(); }, 1000);
		const statusTicker = setInterval(() => {
			if (!stopped && session.connection === 'live') void refreshStatusExtras();
		}, 30_000);
		if (session.token) void load();
		else loading = false;
		return () => {
			stopped = true;
			clearInterval(ticker);
			clearInterval(statusTicker);
			if (retryTimer) clearTimeout(retryTimer);
			detachSocket();
			if (session.connection !== 'idle') session.connection = 'idle';
		};
	});

	async function refreshStatusExtras(): Promise<void> {
		if (stopped || !session.token) return;
		const result = await apiRequest<StatusSample>('/status');
		if (!result.ok || !result.data) return;
		statusExtras = {
			inhibitor: result.data.agent.inhibitor ?? null,
			sftp: result.data.sftp ?? result.data.agent.sftp ?? null
		};
	}

	async function load(): Promise<void> {
		loading = true;
		errorText = '';
		const result = await apiRequest<StatusSample>('/status');
		loading = false;
		if (!result.ok || !result.data) {
			errorText = errorMessage(result);
			session.connection = 'offline';
			return;
		}
		sample = result.data;
		history = [result.data];
		statusExtras = {
			inhibitor: result.data.agent.inhibitor ?? null,
			sftp: result.data.sftp ?? result.data.agent.sftp ?? null
		};
		if (!session.token) return;
		if (session.connection === 'live') void refreshStatusExtras();
		else connect();
	}

	function scheduleRetry(): void {
		if (stopped) return;
		attempt += 1;
		const delay = RETRY_DELAYS[Math.min(attempt - 1, RETRY_DELAYS.length - 1)];
		if (retryTimer) clearTimeout(retryTimer);
		retryTimer = setTimeout(() => { retryTimer = null; connect(); }, delay);
		session.connection = 'reconnecting';
	}

	function connect(): void {
		if (stopped || !session.token) return;
		if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
		session.connection = attempt === 0 ? 'connecting' : 'reconnecting';
		detachSocket();
		let extrasRefreshed = false;
		const ws = new WebSocket(wsUrl('/ws/metrics'));
		socket = ws;
		ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: session.token }));
		ws.onmessage = (event) => {
			if (socket !== ws || stopped) return;
			try {
				const next = JSON.parse(String(event.data)) as Sample;
				if (typeof next.seq !== 'number' || !next.battery) return;
				sample = next;
				history = [...history, next].slice(-120);
				attempt = 0;
				session.connection = 'live';
				// WS /status extras are not in the metrics frame, so refresh once
				// after this socket becomes live, then on the 30s statusTicker.
				if (!extrasRefreshed) {
					extrasRefreshed = true;
					void refreshStatusExtras();
				}
			} catch { /* ignore malformed frame */ }
		};
		ws.onclose = () => {
			if (socket !== ws || stopped) return;
			socket = null;
			scheduleRetry();
		};
		ws.onerror = () => { try { ws.close(); } catch { /* noop */ } };
	}

	const snapshotAge = $derived(sample ? Math.max(0, (clock - sample.ts) / 1000) : 0);
	const offline = $derived(session.connection === 'offline' && sample !== null);
	const reconnecting = $derived(session.connection === 'reconnecting');
	const activeInhibitor = $derived(statusExtras.inhibitor ?? sample?.agent.inhibitor ?? null);
	const activeSftp = $derived(statusExtras.sftp ?? sample?.sftp ?? sample?.agent.sftp ?? null);
	const cpuHistory = $derived(history.map((s) => s.cpu?.percent).filter((v): v is number => v !== null));
	const netHistory = $derived(
		history
			.map((s) => {
				const iface = s.default_route ? s.network.find((n) => n.name === s.default_route) : undefined;
				return iface?.down_bytes_per_second ?? null;
			})
			.filter((v): v is number => v !== null)
	);
	const memHistory = $derived(history.map((s) => s.memory?.used_percent).filter((v): v is number => v !== null));
</script>

{#if !session.token}
	<Card.Root>
		<Card.Header>
			<Card.Title>Connect this desktop to your laptop</Card.Title>
			<Card.Description>Pair once, then stream live telemetry over the Laplink agent.</Card.Description>
		</Card.Header>
		<Card.Content class="space-y-3">
			<p class="text-sm text-muted-foreground">
				Agent base is <span class="font-mono text-foreground">{session.base}</span>. No token is saved yet.
			</p>
			<Button onclick={() => goto('/pair')}>Open pairing</Button>
		</Card.Content>
	</Card.Root>
{:else}
	<div class="space-y-4">
		{#if offline}
			<Alert.Root variant="destructive">
				<CircleExclamationPoint class="size-4" />
				<Alert.Title>Offline: showing last snapshot</Alert.Title>
				<Alert.Description>
					Last sample {formatClock(sample?.ts)} ({formatAge(snapshotAge)} old). The laptop may be asleep or unreachable at {session.base}.
				</Alert.Description>
			</Alert.Root>
		{:else if reconnecting}
			<Alert.Root>
				<Activity class="size-4" />
				<Alert.Title>Reconnecting</Alert.Title>
				<Alert.Description>Retrying the metrics stream at {session.base}. Showing the last received sample.</Alert.Description>
			</Alert.Root>
		{/if}
		{#if errorText}
			<Alert.Root variant="destructive">
				<CircleExclamationPoint class="size-4" />
				<Alert.Title>Could not read /status</Alert.Title>
				<Alert.Description>{errorText}</Alert.Description>
			</Alert.Root>
		{/if}

		<div class="flex flex-wrap items-center justify-between gap-2">
			<div class="flex items-center gap-2 font-mono text-xs text-muted-foreground">
				<Activity class="size-3.5" aria-hidden="true" />
				<span>seq {sample?.seq ?? '—'}</span>
				<span>·</span>
				<span>sample {formatClock(sample?.ts)}</span>
				{#if sample?.boot}<span>· boot {sample.boot.slice(0, 8)}</span>{/if}
			</div>
			<Button variant="outline" size="sm" onclick={() => void load()}>
				<RefreshCw class="size-3.5" aria-hidden="true" />
				Refresh
			</Button>
		</div>

		{#if loading && !sample}
			<div class="grid gap-4 md:grid-cols-3">
				{#each [0, 1, 2] as i (i)}
					<Card.Root><Card.Content class="space-y-3 py-6"><Skeleton class="h-4 w-24" /><Skeleton class="h-10 w-32" /><Skeleton class="h-2 w-full" /></Card.Content></Card.Root>
				{/each}
			</div>
		{:else if sample}
			<div class="grid gap-4 lg:grid-cols-3">
				<Card.Root class="lg:col-span-1">
					<Card.Header class="pb-2">
						<Card.Description class="font-mono text-xs tracking-widest uppercase">Battery · headline</Card.Description>
					</Card.Header>
					<Card.Content class="space-y-3">
						<div class="flex items-baseline gap-3">
							<span class="text-5xl font-semibold tabular-nums tracking-tight">{formatPercent(sample.battery.percent)}</span>
							<Badge variant={sample.battery.state === 'charging' ? 'default' : 'secondary'}>
								{sample.battery.state ?? 'unknown state'}
							</Badge>
						</div>
						<Progress value={sample.battery.percent ?? 0} max={100} aria-label="Battery charge" />
						<div class="grid grid-cols-2 gap-2 font-mono text-xs text-muted-foreground">
							<span>Plugged: {sample.battery.plugged === null ? 'n/a' : sample.battery.plugged ? 'yes' : 'no'}</span>
							<span>Health: {formatPercent(sample.battery.health_percent)}</span>
							<span>Empty: {sample.battery.seconds_to_empty ? formatDuration(sample.battery.seconds_to_empty) : 'n/a'}</span>
							<span>Full: {sample.battery.seconds_to_full ? formatDuration(sample.battery.seconds_to_full) : 'n/a'}</span>
						</div>
						{#if Object.keys(sample.battery.reasons ?? {}).length > 0}
							<p class="text-xs text-muted-foreground">Reasons: {Object.values(sample.battery.reasons).join('; ')}</p>
						{/if}
					</Card.Content>
				</Card.Root>

				<Card.Root>
					<Card.Header class="pb-2">
						<Card.Description class="font-mono text-xs tracking-widest uppercase">Processor</Card.Description>
					</Card.Header>
					<Card.Content class="space-y-3">
						<div class="flex items-baseline justify-between">
							<span class="text-3xl font-semibold tabular-nums">{formatPercent(sample.cpu.percent)}</span>
							<span class="font-mono text-xs text-muted-foreground">user {formatPercent(sample.cpu.user_percent)} · sys {formatPercent(sample.cpu.system_percent)}</span>
						</div>
						<Sparkline values={cpuHistory} token="var(--chart-1)" label="CPU utilisation history" />
						<div class="flex flex-wrap gap-1.5">
							{#each sample.cpu.per_core ?? [] as core, i (i)}
								<Badge variant="outline" class="font-mono text-xs">c{i} {formatPercent(core)}</Badge>
							{/each}
						</div>
					</Card.Content>
				</Card.Root>

				<Card.Root>
					<Card.Header class="pb-2">
						<Card.Description class="font-mono text-xs tracking-widest uppercase">Memory · load</Card.Description>
					</Card.Header>
					<Card.Content class="space-y-3">
						<div class="flex items-baseline justify-between">
							<span class="text-3xl font-semibold tabular-nums">{formatPercent(sample.memory.used_percent)}</span>
							<span class="font-mono text-xs text-muted-foreground">{formatBytes(sample.memory.available_bytes)} free</span>
						</div>
						<Progress value={sample.memory.used_percent ?? 0} max={100} aria-label="Memory used" />
						<Sparkline values={memHistory} token="var(--chart-2)" label="Memory utilisation history" />
						<p class="font-mono text-xs text-muted-foreground">
							load {sample.load.one ?? 'n/a'} / {sample.load.five ?? 'n/a'} / {sample.load.fifteen ?? 'n/a'}
							· uptime {formatDuration(sample.uptime_seconds)}
						</p>
					</Card.Content>
				</Card.Root>
			</div>

			<div class="grid gap-4 lg:grid-cols-2">
				<Card.Root>
					<Card.Header class="pb-2">
						<Card.Description class="font-mono text-xs tracking-widest uppercase">Network</Card.Description>
					</Card.Header>
					<Card.Content class="space-y-3">
						<Sparkline values={netHistory} token="var(--chart-1)" label="Default route download history" />
						<p class="font-mono text-xs text-muted-foreground">
							default route {sample.default_route ?? 'n/a'} · gateway {sample.gateway_ms === null ? 'n/a' : `${sample.gateway_ms} ms`}
						</p>
						{#if sample.network.length === 0}
							<p class="text-sm text-muted-foreground">No network interfaces reported.</p>
						{:else}
							<div class="space-y-2">
								{#each sample.network as iface (iface.name)}
									<div class="flex items-center justify-between gap-2 font-mono text-xs">
										<span class="font-medium text-foreground">{iface.name}</span>
										<span>↓ {formatRate(iface.down_bytes_per_second)} · ↑ {formatRate(iface.up_bytes_per_second)}</span>
									</div>
								{/each}
							</div>
						{/if}
					</Card.Content>
				</Card.Root>

				<Card.Root>
					<Card.Header class="pb-2">
						<Card.Description class="font-mono text-xs tracking-widest uppercase">Disk &amp; temperature</Card.Description>
					</Card.Header>
					<Card.Content class="space-y-3">
						{#if sample.disks.length === 0}
							<p class="text-sm text-muted-foreground">No disk mounts reported.</p>
						{:else}
							{#each sample.disks as disk (disk.mount)}
								<div class="space-y-1">
									<div class="flex justify-between font-mono text-xs">
										<span>{disk.mount}</span>
										<span>{formatPercent(disk.used_percent)} · {formatBytes(disk.free_bytes)} free</span>
									</div>
									<Progress value={disk.used_percent ?? 0} max={100} aria-label="Disk {disk.mount} used" />
								</div>
							{/each}
						{/if}
						<Separator />
						{#if sample.temperatures.length > 0}
							<div class="flex flex-wrap gap-2">
								{#each sample.temperatures as temp (temp.label)}
									<Badge variant="outline" class="font-mono text-xs">{temp.label} {temp.celsius}°C</Badge>
								{/each}
							</div>
						{:else}
							<p class="text-xs text-muted-foreground">{sample.temperatures_reason ?? 'No temperature sensors.'}</p>
						{/if}
					</Card.Content>
				</Card.Root>
			</div>

			<div class="grid gap-4 lg:grid-cols-2">
				<Card.Root>
					<Card.Header class="pb-2">
						<Card.Description class="font-mono text-xs tracking-widest uppercase">Top processes</Card.Description>
					</Card.Header>
					<Card.Content>
						{#if sample.processes.top_cpu.length === 0}
							<p class="text-sm text-muted-foreground">{sample.processes.reason ?? 'No process data yet.'}</p>
						{:else}
							<div class="space-y-1.5 font-mono text-xs">
								{#each sample.processes.top_cpu.slice(0, 8) as proc (`${proc.pid}-${proc.command}`)}
									<div class="flex justify-between gap-2">
										<span class="truncate text-foreground">{proc.command}</span>
										<span class="shrink-0 text-muted-foreground">{proc.pid} · {formatPercent(proc.percent)}</span>
									</div>
								{/each}
							</div>
						{/if}
					</Card.Content>
				</Card.Root>

				<Card.Root>
					<Card.Header class="pb-2">
						<Card.Description class="font-mono text-xs tracking-widest uppercase">Agent state</Card.Description>
					</Card.Header>
					<Card.Content class="space-y-2 text-sm">
						<div class="flex flex-wrap gap-2">
							<Badge variant="outline">agent {sample.agent.version}</Badge>
							<Badge variant="outline">uptime {formatDuration(sample.agent.uptime_seconds)}</Badge>
							{#if activeInhibitor}
								<Badge variant={activeInhibitor.active ? 'default' : 'secondary'}>
									inhibitor {activeInhibitor.active ? 'active' : 'off'}
								</Badge>
							{/if}
							{#if activeSftp}
								<Badge variant={activeSftp.state === 'drifted' ? 'destructive' : activeSftp.state === 'synced' ? 'default' : 'secondary'}>
									SFTP {activeSftp.state}
								</Badge>
							{/if}
						</div>
						<p class="text-xs text-muted-foreground">
							SFTP drift and base settings live in <span class="text-foreground">Settings</span>. Laptop agent runs on {session.base}.
						</p>
					</Card.Content>
				</Card.Root>
			</div>
		{/if}
	</div>
{/if}
