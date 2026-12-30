<script lang="ts">
	import { onMount } from 'svelte';
	import * as Alert from '$lib/components/ui/alert/index.js';
	import * as Card from '$lib/components/ui/card/index.js';
	import * as Tabs from '$lib/components/ui/tabs/index.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import { Separator } from '$lib/components/ui/separator/index.js';
	import { Skeleton } from '$lib/components/ui/skeleton/index.js';
	import { apiRequest, errorMessage, isAgentBase, loadRoots, parseRootLine, setRoots, setToken } from '$lib/api.ts';
	import { clearPairing, session, syncSession, updateBase } from '$lib/session.svelte.ts';
	import type { StatusSample } from '$lib/types.ts';
	import { CircleCheck, CircleExclamationPoint, KeyRound, Link, RefreshCw } from '@lucide/svelte';

	let baseInput = $state('');
	let tokenInput = $state('');
	let readRootsText = $state('');
	let writeRootsText = $state('');
	let loading = $state(true);
	let testing = $state(false);
	let errorText = $state('');
	let notice = $state('');
	let status = $state<StatusSample | null>(null);

	onMount(() => {
		syncSession();
		baseInput = session.base;
		tokenInput = session.token ?? '';
		refreshRootsText();
		void load();
	});

	function refreshRootsText(): void {
		const roots = loadRoots();
		readRootsText = roots.filter((r) => !r.writable).map((r) => r.id).join('\n');
		writeRootsText = roots.filter((r) => r.writable).map((r) => r.id).join('\n');
	}

	async function load(): Promise<void> {
		loading = true;
		errorText = '';
		const result = await apiRequest<StatusSample>('/status');
		loading = false;
		if (!result.ok || !result.data) {
			status = null;
			session.connection = 'offline';
			errorText = errorMessage(result);
			return;
		}
		status = result.data;
		session.connection = 'live';
	}

	function saveConnection(): void {
		if (!isAgentBase(baseInput)) {
			errorText = 'Base URL must be a Tailscale HTTPS MagicDNS address (https://<node>.<tailnet>.ts.net on port 443 or 8443) or loopback port 4319 (http://127.0.0.1:4319 or http://localhost:4319) for local development, matching the desktop CSP.';
			return;
		}
		session.base = updateBase(baseInput);
		baseInput = session.base;
		setToken(tokenInput.trim() || null);
		syncSession();
		notice = 'Connection settings saved locally in this desktop app.';
		errorText = '';
		void load();
	}

	function saveRoots(): void {
		const parsed = [...parseRootLine(readRootsText, false), ...parseRootLine(writeRootsText, true)];
		setRoots(parsed);
		refreshRootsText();
		notice = `Saved ${parsed.length} root id(s) for browsing.`;
	}
</script>

<div class="space-y-4">
	<Tabs.Root value="connection">
		<Tabs.List>
			<Tabs.Trigger value="connection">Connection</Tabs.Trigger>
			<Tabs.Trigger value="agent">Agent &amp; SFTP</Tabs.Trigger>
			<Tabs.Trigger value="roots">Browse roots</Tabs.Trigger>
		</Tabs.List>

		<Tabs.Content value="connection" class="mt-4">
			<Card.Root>
				<Card.Header>
					<Card.Title>Agent connection</Card.Title>
					<Card.Description>Use the Tailscale HTTPS MagicDNS URL for normal use, including away from home on your tailnet. Loopback is local dev only. Token is kept in local storage on this machine.</Card.Description>
				</Card.Header>
				<Card.Content class="space-y-4">
					{#if errorText}<Alert.Root variant="destructive"><CircleExclamationPoint class="size-4" /><Alert.Title>Connection failed</Alert.Title><Alert.Description>{errorText}</Alert.Description></Alert.Root>{/if}
					{#if notice}<Alert.Root><CircleCheck class="size-4" /><Alert.Title>Saved</Alert.Title><Alert.Description>{notice}</Alert.Description></Alert.Root>{/if}

					<div class="grid gap-2">
						<Label for="settings-base">Base URL</Label>
						<Input id="settings-base" bind:value={baseInput} placeholder="https://<node>.<tailnet>.ts.net" aria-invalid={!isAgentBase(baseInput)} />
						<p class="text-xs text-muted-foreground">Normal path: your laptop's Tailscale HTTPS MagicDNS URL (https://...ts.net), which works away from home on your tailnet; a private Serve URL may use port 8443 so an existing Funnel can keep 443. Loopback http://127.0.0.1:4319 or http://localhost:4319 is local dev only. The desktop CSP and HTTP capability refuse other hosts and ports.</p>
					</div>
					<div class="grid gap-2">
						<Label for="settings-token">Device token</Label>
						<Input id="settings-token" bind:value={tokenInput} type="password" placeholder="Paste the token from pair submit or rotate" autocomplete="off" />
					</div>
					<div class="flex flex-wrap gap-2">
						<Button onclick={saveConnection}><Link class="size-4" aria-hidden="true" /> Save and test</Button>
						<Button variant="outline" onclick={() => void load()} disabled={testing}><RefreshCw class="size-4" aria-hidden="true" /> Refresh status</Button>
						<Button variant="destructive" onclick={() => { clearPairing(); tokenInput = ''; notice = 'Cleared stored pairing.'; }}>Clear pairing</Button>
					</div>
					<Separator />
					<div class="flex flex-wrap gap-2">
						<Badge variant="outline">base {session.base}</Badge>
						<Badge variant="outline">connection {session.connection}</Badge>
						<Badge variant="outline">device {session.deviceId ?? 'none'}</Badge>
						<Badge variant="outline">scopes {session.scopes.join(', ') || 'none'}</Badge>
					</div>
				</Card.Content>
			</Card.Root>
		</Tabs.Content>

		<Tabs.Content value="agent" class="mt-4">
			<Card.Root>
				<Card.Header>
					<Card.Title>Agent health, SFTP &amp; drift</Card.Title>
					<Card.Description>Read directly from GET /status on the configured laptop.</Card.Description>
				</Card.Header>
				<Card.Content class="space-y-4">
					{#if loading}
						<div class="space-y-2"><Skeleton class="h-8 w-1/2" /><Skeleton class="h-16 w-full" /></div>
					{:else if !status}
						<p class="text-sm text-muted-foreground">No status available. Check the base URL and token above.</p>
					{:else}
						<div class="flex flex-wrap gap-2">
							<Badge variant="outline">agent {status.agent.version}</Badge>
							{#if status.agent.inhibitor}
								<Badge variant={status.agent.inhibitor.active ? 'default' : 'secondary'}>inhibitor {status.agent.inhibitor.active ? 'active' : 'off'}</Badge>
							{/if}
							{#if status.sftp}
								<Badge variant={status.sftp.state === 'drifted' ? 'destructive' : status.sftp.state === 'synced' ? 'default' : 'secondary'}>SFTP {status.sftp.state}</Badge>
							{/if}
						</div>
						{#if status.sftp}
							<div class="grid gap-2 font-mono text-xs sm:grid-cols-2">
								<p>enabled: {String(status.sftp.enabled)}</p>
								<p>port: {status.sftp.port}</p>
								<p>user: {status.sftp.user}</p>
								<p>sidecar: {status.sftp.sidecar}</p>
								<p class="truncate">roots fingerprint: {status.sftp.fingerprint}</p>
								<p>host hint: {status.sftp.host_hint ?? status.sftp.host_hint_reason ?? 'n/a'}</p>
							</div>
							{#if status.sftp.state === 'drifted'}
								<Alert.Root variant="destructive">
									<CircleExclamationPoint class="size-4" />
									<Alert.Title>SFTP roots drifted</Alert.Title>
									<Alert.Description>Run <span class="font-mono">laplink admin sftp sync</span> on the laptop to regenerate the sidecar mapping.</Alert.Description>
								</Alert.Root>
							{:else if status.sftp.state === 'not_configured'}
								<p class="text-xs text-muted-foreground">SFTP is not configured on this laptop yet. Run <span class="font-mono text-foreground">laplink admin sftp sync</span> when ready.</p>
							{/if}
						{/if}
						{#if status.agent.inhibitor?.reason}
							<p class="text-xs text-muted-foreground">Inhibitor: {status.agent.inhibitor.reason}</p>
						{/if}
					{/if}
				</Card.Content>
			</Card.Root>
		</Tabs.Content>

		<Tabs.Content value="roots" class="mt-4">
			<Card.Root>
				<Card.Header>
					<Card.Title>File root ids</Card.Title>
					<Card.Description>Root ids defined in <span class="font-mono text-foreground">~/.config/laplink/config.json</span> on the laptop. The agent enforces the real paths.</Card.Description>
				</Card.Header>
				<Card.Content class="space-y-3">
					<p class="text-xs text-muted-foreground">The agent does not publish root ids over HTTP, so this desktop uses the ids you enter here. Read roots refuse uploads and edits; write roots allow them. The agent still enforces the real paths and writable flags.</p>
					<div class="grid gap-2 sm:grid-cols-2">
						<div class="grid gap-2">
							<Label for="settings-read-roots">Read root ids (one per line)</Label>
							<textarea id="settings-read-roots" bind:value={readRootsText} rows="5" class="flex w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs text-foreground"></textarea>
						</div>
						<div class="grid gap-2">
							<Label for="settings-write-roots">Write root ids (one per line)</Label>
							<textarea id="settings-write-roots" bind:value={writeRootsText} rows="5" class="flex w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs text-foreground"></textarea>
						</div>
					</div>
					<Button onclick={saveRoots}><KeyRound class="size-4" aria-hidden="true" /> Save root ids</Button>
				</Card.Content>
			</Card.Root>
		</Tabs.Content>
	</Tabs.Root>
</div>
