<script lang="ts">
	import { onMount } from 'svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { apiRequest, errorMessage, saveBase } from '#lib/api.ts';
	import { parseStatus } from '#lib/validation.ts';
	import { formatDuration } from '#lib/format.ts';
	import { parseRootLine, loadRoots, saveRoots, type RootChoice } from '#lib/roots.ts';
	import { clearPaired, hydrateSession, session } from '#lib/session.svelte.ts';
	import type { StatusSample } from '#lib/types.ts';

	let status = $state<StatusSample | null>(null);
	let errorText = $state('');
	let notice = $state('');
	let baseUrl = $state('');
	let readIds = $state('');
	let writeIds = $state('');
	let roots = $state<RootChoice[]>([]);
	let speedtestProbe = $state('');

	function refreshRootsText(): void {
		roots = loadRoots();
		readIds = roots.filter((r) => !r.writable).map((r) => r.id).join(', ');
		writeIds = roots.filter((r) => r.writable).map((r) => r.id).join(', ');
	}

	async function load(): Promise<void> {
		errorText = '';
		const result = await apiRequest<unknown>('/status', { token: session.token });
		if (!result.ok || !result.data) {
			errorText = errorMessage(result.code, result.message);
			status = null;
		} else {
			const parsed = parseStatus(result.data);
			if (!parsed.success) {
				const first = parsed.issues[0];
				const where = first?.path?.map((p) => p.key).join('.') ?? 'unknown field';
				status = null;
				errorText = 'status_invalid: the agent status failed validation at ' + where + ' (' + (first?.message ?? 'invalid') + '). Showing no agent data rather than unverified values.';
			} else {
				status = parsed.output as unknown as StatusSample;
			}
		}
		const probe = await apiRequest('/speedtest', { token: session.token });
		speedtestProbe = probe.ok
			? 'a last result is stored on the agent'
			: probe.code === 'speedtest_no_result'
				? 'no result stored yet; program availability is decided when a run starts'
				: 'unavailable: ' + (probe.message ?? probe.code ?? 'unknown');
	}

	onMount(() => {
		void hydrateSession().then(() => {
			baseUrl = session.base;
			refreshRootsText();
			void load();
		});
	});

	const sftp = $derived(status?.sftp ?? status?.agent.sftp ?? null);
	const inhibitor = $derived(status?.agent.inhibitor ?? null);
	const drifted = $derived(sftp?.state === 'drifted');

	function sftpCopyText(): string {
		if (!sftp) return '';
		const lines = [
			'Host: ' + (sftp.host_hint ?? 'unavailable: ' + (sftp.host_hint_reason ?? 'no host hint')),
			'Port: ' + String(sftp.port),
			'User: ' + sftp.user,
			'Sidecar: ' + sftp.sidecar,
			'State: ' + sftp.state,
			'Fingerprint: ' + sftp.fingerprint
		];
		return lines.join('\n');
	}

	async function copySftp(): Promise<void> {
		try {
			await navigator.clipboard.writeText(sftpCopyText());
			notice = 'SFTP connection block copied.';
		} catch {
			notice = 'Copy failed in this browser. Select the values above manually.';
		}
	}

	function saveLocal(): void {
		session.base = saveBase(baseUrl);
		const merged = [...parseRootLine(readIds, false), ...parseRootLine(writeIds, true)];
		saveRoots(merged);
		refreshRootsText();
		notice = 'Local settings saved in this browser only. The agent config is unchanged.';
	}
</script>

<div class="grid gap-3 lg:grid-cols-2">
	<Card.Root>
		<Card.Header>
			<div><Card.Title>Agent</Card.Title><Card.Description>Read-only, straight from GET /status.</Card.Description></div>
			<Button size="sm" variant="outline" onclick={load}>Refresh</Button>
		</Card.Header>
		<Card.Content class="space-y-1.5 text-xs text-slate-300">
			{#if errorText}<p class="rounded-md border border-red-900 bg-red-950/30 p-2 text-red-200">{errorText}</p>{/if}
			<p><span class="text-slate-500">Agent version</span> {status?.agent.version ?? 'unknown'}</p>
			<p><span class="text-slate-500">Agent uptime</span> {formatDuration(status?.agent.uptime_seconds)}</p>
			<p>
				<span class="text-slate-500">Sleep inhibitor</span>
				{#if inhibitor}
					{inhibitor.active ? 'active' : inhibitor.enabled ? 'enabled, not active' : 'disabled: ' + (inhibitor.reason ?? 'off')}
				{:else}not reported by this agent{/if}
			</p>
			<p><span class="text-slate-500">Speed test</span> {speedtestProbe || 'not probed yet'}</p>
			<p class="pt-1 leading-relaxed text-slate-500">
				Transport hint: the agent binds loopback on the laptop only. This app reaches it through whatever
				exposure you set up outside the app (tailnet serve or an Access-gated tunnel). The base URL below
				is the only address this browser uses, and it is stored locally.
			</p>
		</Card.Content>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<div><Card.Title>SFTP connection</Card.Title><Card.Description>Read-only. Key auth only; the private key never passes through this app.</Card.Description></div>
			{#if sftp}<Badge variant={drifted ? 'destructive' : sftp.enabled ? 'default' : 'outline'}>{sftp.state}</Badge>{/if}
		</Card.Header>
		<Card.Content class="space-y-1.5 text-xs text-slate-300">
			{#if sftp}
				<p><span class="text-slate-500">Enabled</span> {sftp.enabled ? 'yes' : 'no'}</p>
				<p>
					<span class="text-slate-500">Host</span>
					{#if sftp.host_hint}<span class="font-mono">{sftp.host_hint}</span>{:else}<span class="text-amber-300">unavailable: {sftp.host_hint_reason ?? 'no host hint'}</span>{/if}
				</p>
				<p><span class="text-slate-500">Port</span> <span class="font-mono">{sftp.port}</span></p>
				<p><span class="text-slate-500">User</span> <span class="font-mono">{sftp.user}</span></p>
				<p><span class="text-slate-500">Sidecar</span> {sftp.sidecar}</p>
				<p class="break-all"><span class="text-slate-500">Roots fingerprint</span> <span class="font-mono text-[10px]">{sftp.fingerprint}</span></p>
				{#if drifted}
					<p class="rounded-md border border-amber-900/60 bg-amber-950/20 p-2 text-amber-200">
						sftp_roots_drifted: roots changed since the last sync. On the laptop run: laplink admin sftp sync
					</p>
				{/if}
				<p class="text-[11px] leading-relaxed text-slate-500">
					Tailnet members only, on port {sftp.port}. Off the tailnet an SFTP client times out; the in-app file browser keeps working.
					One virtual folder per root id, at /&#60;root-id&#62;.
				</p>
				<Button size="sm" variant="outline" onclick={copySftp}>Copy connection block</Button>
			{:else}
				<p class="text-slate-500">No SFTP block reported. Pair a device, then refresh.</p>
			{/if}
		</Card.Content>
	</Card.Root>

	<Card.Root class="lg:col-span-2">
		<Card.Header>
			<div><Card.Title>Local settings</Card.Title><Card.Description>Local only: stored in this browser, never sent as config. The agent never learns these values.</Card.Description></div>
			<Badge variant="outline">local only</Badge>
		</Card.Header>
		<Card.Content class="space-y-3 text-sm">
			{#if notice}<p class="rounded-md border border-emerald-900 bg-emerald-950/30 p-2 text-xs text-emerald-200">{notice}</p>{/if}
			<div>
				<label class="text-xs font-medium text-slate-400" for="settings-base">Agent base URL (local only)</label>
				<Input id="settings-base" bind:value={baseUrl} placeholder="https://your-laptop.example or http://127.0.0.1:4319" />
				<p class="mt-1 text-[11px] text-slate-500">Resolution order: localStorage laplink_base, then ?base= once, then same-origin. Empty means same-origin.</p>
			</div>
			<div class="grid gap-2 sm:grid-cols-2">
				<div>
					<label class="text-xs font-medium text-slate-400" for="settings-read-roots">Read root ids (local only)</label>
					<Input id="settings-read-roots" bind:value={readIds} placeholder="docs, media" />
				</div>
				<div>
					<label class="text-xs font-medium text-slate-400" for="settings-write-roots">Write root ids (local only)</label>
					<Input id="settings-write-roots" bind:value={writeIds} placeholder="drop" />
				</div>
			</div>
			<p class="text-[11px] leading-relaxed text-slate-500">
				The agent does not publish root ids over HTTP, so Files reads the ids you type here.
				Read roots refuse uploads and trash; write roots allow them. Current roots:
				{#if roots.length > 0}{roots.map((r) => r.id + (r.writable ? ' (write)' : ' (read)')).join(', ')}{:else}none saved{/if}.
			</p>
			<div class="flex flex-wrap gap-2">
				<Button size="sm" onclick={saveLocal}>Save local settings</Button>
				<Button size="sm" variant="outline" onclick={() => { void clearPaired().then(() => { notice = 'Local token cleared.'; }); }}>Clear local token</Button>
			</div>
		</Card.Content>
	</Card.Root>
</div>