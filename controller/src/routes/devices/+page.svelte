<script lang="ts">
	import { onMount } from 'svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { apiRequest, errorMessage } from '#lib/api.ts';
	import { formatClock } from '#lib/format.ts';
	import { clearPaired, hydrateSession, session } from '#lib/session.svelte.ts';
	import type { Device } from '#lib/types.ts';

	let devices = $state<Device[]>([]);
	let loading = $state(true);
	let errorText = $state('');
	let notice = $state('');
	let revokeTarget = $state<Device | null>(null);
	let busy = $state(false);

	async function load(): Promise<void> {
		loading = true;
		errorText = '';
		const result = await apiRequest<{ devices: Device[] }>('/devices', { token: session.token });
		loading = false;
		if (!result.ok || !result.data) {
			errorText = errorMessage(result.code, result.message);
			devices = [];
			return;
		}
		devices = result.data.devices;
	}

	async function revoke(): Promise<void> {
		if (!revokeTarget) return;
		const target = revokeTarget;
		busy = true;
		errorText = '';
		const result = await apiRequest('/devices/' + encodeURIComponent(target.id) + '/revoke', { method: 'POST', token: session.token });
		busy = false;
		if (!result.ok) {
			errorText = errorMessage(result.code, result.message);
			revokeTarget = null;
			return;
		}
		revokeTarget = null;
		if (target.id === session.deviceId) {
			await clearPaired();
			notice = 'This device was revoked. Its local token is cleared; pair again to reconnect.';
			devices = devices.filter((d) => d.id !== target.id);
			return;
		}
		notice = 'Revoked ' + target.name + '.';
		await load();
	}

	onMount(() => { void hydrateSession().then(load); });

	const dialogOpen = $derived(revokeTarget !== null);
</script>

<div class="space-y-3">
	<Card.Root>
		<Card.Header>
			<div>
				<Card.Title>Devices</Card.Title>
				<Card.Description>Every token the agent knows. Scope changes happen only at the PC terminal (laplink admin devices confirm).</Card.Description>
			</div>
			<Button size="sm" variant="outline" onclick={load} disabled={loading}>{loading ? 'Loading...' : 'Refresh'}</Button>
		</Card.Header>
		<Card.Content class="space-y-2">
			{#if !session.token}
				<p class="text-xs text-slate-300">No device token yet. <a class="text-sky-400 underline" href="/pair">Open pairing</a>.</p>
			{/if}
			{#if errorText}<p class="rounded-md border border-red-900 bg-red-950/30 p-2 text-xs text-red-200">{errorText}</p>{/if}
			{#if notice}<p class="rounded-md border border-emerald-900 bg-emerald-950/30 p-2 text-xs text-emerald-200">{notice}</p>{/if}

			{#each devices as device (device.id)}
				<div class="flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/50 p-3 text-xs">
					<div class="min-w-40">
						<p class="text-sm font-medium text-slate-100">{device.name} {#if device.id === session.deviceId}<span class="text-sky-400">(this device)</span>{/if}</p>
						<p class="font-mono text-[10px] text-slate-500">{device.id}</p>
						<p class="text-[11px] text-slate-500">created {formatClock(device.created_at)} · last seen {device.last_seen_at ? formatClock(device.last_seen_at) : 'never'}</p>
					</div>
					<Badge variant={device.state === 'enabled' ? 'default' : device.revoked_at ? 'destructive' : 'secondary'}>{device.state}</Badge>
					<div class="flex flex-wrap items-center gap-1">
						{#each device.scopes as scope (scope)}<Badge variant="outline">{scope}</Badge>{/each}
						{#if device.scopes.length === 0}<span class="text-slate-500">no scopes</span>{/if}
					</div>
					{#if device.revoked_at}<span class="font-mono text-[10px] text-slate-500">revoked {formatClock(device.revoked_at)}</span>{/if}
					{#if !device.revoked_at}
						<Button size="sm" variant="destructive" class="ml-auto" onclick={() => { revokeTarget = device; }}>Revoke</Button>
					{/if}
				</div>
			{:else}
				{#if !loading}<p class="text-xs text-slate-500">No devices listed. Pending devices appear here before PC confirm.</p>{/if}
			{/each}
		</Card.Content>
	</Card.Root>
</div>

<Dialog.Root open={dialogOpen} onclose={() => { revokeTarget = null; }}>
	{#if revokeTarget}
		<Dialog.Header>
			<Dialog.Title>Revoke {revokeTarget.name}?</Dialog.Title>
			<Dialog.Description>
				Its token stops working on the next request.
				{#if revokeTarget.id === session.deviceId}This is this device: the local token will be cleared and you will return to pairing.{/if}
			</Dialog.Description>
		</Dialog.Header>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => { revokeTarget = null; }}>Cancel</Button>
			<Button variant="destructive" disabled={busy} onclick={revoke}>{busy ? 'Working...' : 'Revoke device'}</Button>
		</Dialog.Footer>
	{/if}
</Dialog.Root>