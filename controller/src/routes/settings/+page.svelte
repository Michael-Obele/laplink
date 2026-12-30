<script lang="ts">
	import { onMount } from 'svelte';
	import { Button, Card, Progress, Snackbar, TextField } from 'material/svelte';
	import Notice from '#lib/components/Notice.svelte';
	import { apiRequest, errorMessage, saveBase } from '#lib/api.ts';
	import { parseStatus } from '#lib/validation.ts';
	import { formatDuration } from '#lib/format.ts';
	import { parseRootLine, loadRoots, saveRoots, type RootChoice } from '#lib/roots.ts';
	import { clearPaired, hydrateSession, session } from '#lib/session.svelte.ts';
	import { saveTheme, theme } from '#lib/theme.svelte.ts';
	import { icons } from '#lib/nav.ts';
	import type { StatusSample } from '#lib/types.ts';

	let status = $state<StatusSample | null>(null);
	let errorText = $state('');
	let notice = $state('');
	let noticeOpen = $state(false);
	let loading = $state(true);
	let baseUrl = $state('');
	let readIds = $state('');
	let writeIds = $state('');
	let roots = $state<RootChoice[]>([]);
	let speedtestProbe = $state('');

	function tell(message: string): void {
		notice = message;
		noticeOpen = true;
	}

	function refreshRootsText(): void {
		roots = loadRoots();
		readIds = roots.filter((r) => !r.writable).map((r) => r.id).join(', ');
		writeIds = roots.filter((r) => r.writable).map((r) => r.id).join(', ');
	}

	async function load(): Promise<void> {
		loading = true;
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
		loading = false;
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
			tell('SFTP connection block copied.');
		} catch {
			tell('Copy failed in this browser. Select the values above manually.');
		}
	}

	function saveLocal(): void {
		session.base = saveBase(baseUrl);
		const merged = [...parseRootLine(readIds, false), ...parseRootLine(writeIds, true)];
		saveRoots(merged);
		refreshRootsText();
		tell('Local settings saved in this browser only. The agent config is unchanged.');
	}
</script>

<div class="space-y-4">
	<div class="grid gap-4 lg:grid-cols-2">
		<Card variant="outlined" headline="Agent" subhead="Read-only, straight from GET /status.">
			{#snippet headerAction()}
				<Button variant="outlined" size="m" icon={icons.refresh} onclick={load} disabled={loading}>
					{loading ? 'Loading' : 'Refresh'}
				</Button>
			{/snippet}
			{#if loading}
				<div class="flex items-center gap-3">
					<Progress variant="circular" indeterminate size={32} ariaLabel="Loading agent status" />
					<span class="text-body-large text-on-surface-variant">Reading agent status…</span>
				</div>
			{/if}
			{#if errorText}<div class="mt-2"><Notice tone="error" message={errorText} /></div>{/if}
			<div class="space-y-2 text-body-large">
				<p><span class="text-on-surface-variant">Agent version</span> {status?.agent.version ?? 'unknown'}</p>
				<p><span class="text-on-surface-variant">Agent uptime</span> {formatDuration(status?.agent.uptime_seconds)}</p>
				<p>
					<span class="text-on-surface-variant">Sleep inhibitor</span>
					{#if inhibitor}
						{inhibitor.active ? 'active' : inhibitor.enabled ? 'enabled, not active' : 'disabled: ' + (inhibitor.reason ?? 'off')}
					{:else}not reported by this agent{/if}
				</p>
				<p><span class="text-on-surface-variant">Speed test</span> {speedtestProbe || 'not probed yet'}</p>
			</div>
			<p class="mt-4 text-body-medium text-on-surface-variant">
				Transport hint: the agent binds loopback on the laptop only. This app reaches it through whatever
				exposure you set up outside the app (tailnet serve or an Access-gated tunnel). The base URL below
				is the only address this browser uses, and it is stored locally.
			</p>
		</Card>

		<Card variant="outlined" headline="SFTP connection">
			<p class="mb-4 text-body-medium text-on-surface-variant">Read-only. Key auth only; the private key never passes through this app.</p>
			{#snippet headerAction()}
				{#if sftp}
					<span
						class="rounded-pill px-3 py-1 text-label-medium font-medium"
						class:bg-error-container={drifted}
						class:text-on-error-container={drifted}
						class:bg-primary-container={!drifted && sftp.enabled}
						class:text-on-primary-container={!drifted && sftp.enabled}
						class:bg-surface-container-highest={!drifted && !sftp.enabled}
						class:text-on-surface-variant={!drifted && !sftp.enabled}
					>{sftp.state}</span>
				{/if}
			{/snippet}
			{#if sftp}
				<div class="space-y-2 text-body-large">
					<p><span class="text-on-surface-variant">Enabled</span> {sftp.enabled ? 'yes' : 'no'}</p>
					<p>
						<span class="text-on-surface-variant">Host</span>
						{#if sftp.host_hint}<span class="font-mono">{sftp.host_hint}</span>{:else}<span class="text-warning">unavailable: {sftp.host_hint_reason ?? 'no host hint'}</span>{/if}
					</p>
					<p><span class="text-on-surface-variant">Port</span> <span class="font-mono">{sftp.port}</span></p>
					<p><span class="text-on-surface-variant">User</span> <span class="font-mono">{sftp.user}</span></p>
					<p><span class="text-on-surface-variant">Sidecar</span> {sftp.sidecar}</p>
					<p class="break-all"><span class="text-on-surface-variant">Roots fingerprint</span> <span class="font-mono text-body-medium">{sftp.fingerprint}</span></p>
				</div>
				{#if drifted}
					<div class="mt-4"><Notice tone="warning" message="sftp_roots_drifted: roots changed since the last sync. On the laptop run: laplink admin sftp sync" /></div>
				{/if}
				<p class="mt-4 text-body-medium text-on-surface-variant">
					Tailnet members only, on port {sftp.port}. Off the tailnet an SFTP client times out; the in-app file browser keeps working.
					One virtual folder per root id, at /&#60;root-id&#62;.
				</p>
				{#snippet actions()}
					<Button variant="outlined" size="m" onclick={copySftp}>Copy connection block</Button>
				{/snippet}
			{:else}
				<Notice tone="info" message="No SFTP block reported. Pair a device, then refresh." />
			{/if}
		</Card>
	</div>

	<Card variant="filled" headline="Local settings">
		{#snippet headerAction()}
			<span class="rounded-pill bg-secondary-container px-3 py-1 text-label-medium text-on-secondary-container">local only</span>
		{/snippet}

		<p class="mb-4 text-body-medium text-on-surface-variant">Local only: stored in this browser, never sent as config. The agent never learns these values.</p>
		<div class="space-y-4">
			<TextField
				label="Agent base URL (local only)"
				bind:value={baseUrl}
				supportingText="Resolution order: localStorage laplink_base, then ?base= once, then same-origin. Empty means same-origin."
			/>
			<div class="grid gap-4 sm:grid-cols-2">
				<TextField label="Read root ids (local only)" bind:value={readIds} supportingText="Comma or space separated ids." />
				<TextField label="Write root ids (local only)" bind:value={writeIds} supportingText="Comma or space separated ids." />
			</div>
			<p class="text-body-medium text-on-surface-variant">
				The agent does not publish root ids over HTTP, so Files reads the ids you type here.
				Read roots refuse uploads and trash; write roots allow them. Current roots:
				{#if roots.length > 0}{roots.map((r) => r.id + (r.writable ? ' (write)' : ' (read)')).join(', ')}{:else}none saved{/if}.
			</p>
		</div>

		{#snippet actions()}
			<Button size="m" onclick={saveLocal}>Save local settings</Button>
			<Button variant="outlined" size="m" icon={theme.mode === 'dark' ? icons.sun : icons.moon} onclick={() => saveTheme(theme.mode === 'dark' ? 'light' : 'dark')}>
				{theme.mode === 'dark' ? 'Light theme' : 'Dark theme'}
			</Button>
			<Button variant="text" size="m" onclick={() => { void clearPaired().then(() => tell('Local token cleared.')); }}>Clear local token</Button>
		{/snippet}
	</Card>
</div>

<Snackbar open={noticeOpen} onclose={() => (noticeOpen = false)} message={notice} duration="long" dismissible />
