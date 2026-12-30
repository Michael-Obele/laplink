<script lang="ts">
	import { onMount } from 'svelte';
	import * as Alert from '$lib/components/ui/alert/index.js';
	import * as Card from '$lib/components/ui/card/index.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Skeleton } from '$lib/components/ui/skeleton/index.js';
	import { apiRequest, errorMessage } from '$lib/api.ts';
	import { clearPairing, savePairing, session, syncSession } from '$lib/session.svelte.ts';
	import { formatClock } from '$lib/format.ts';
	import type { Device } from '$lib/types.ts';
	import { CircleExclamationPoint, Monitor, RefreshCw, RotateCcw, Trash } from '@lucide/svelte';

	let loading = $state(true);
	let errorText = $state('');
	let notice = $state('');
	let devices = $state<Device[]>([]);
	let busyId = $state<string | null>(null);
	let rotatedToken = $state<string | null>(null);

	onMount(() => {
		syncSession();
		void load();
	});

	async function load(): Promise<void> {
		loading = true;
		errorText = '';
		const result = await apiRequest<{ devices: Device[] }>('/devices');
		loading = false;
		if (!result.ok || !result.data) {
			errorText = errorMessage(result);
			devices = [];
			return;
		}
		devices = result.data.devices;
	}

	async function rotate(id: string): Promise<void> {
		busyId = id;
		errorText = '';
		notice = '';
		rotatedToken = null;
		const result = await apiRequest<{ id: string; token: string }>(`/devices/${encodeURIComponent(id)}/rotate`, { method: 'POST' });
		busyId = null;
		if (!result.ok || !result.data) {
			errorText = errorMessage(result);
			return;
		}
		const self = session.deviceId === id;
		if (self) {
			savePairing(result.data.token, session.deviceId ?? id, session.scopes);
			rotatedToken = result.data.token;
			notice = `Rotated ${id}. The new token is saved locally and shown once below; reloads now use it.`;
		} else {
			notice = `Rotated ${id}. The new token was shown once on the laptop terminal.`;
		}
		await load();
	}

	async function revoke(id: string): Promise<void> {
		busyId = id;
		errorText = '';
		notice = '';
		rotatedToken = null;
		const result = await apiRequest<{ id: string; revoked: boolean }>(`/devices/${encodeURIComponent(id)}/revoke`, { method: 'POST' });
		busyId = null;
		if (!result.ok) {
			errorText = errorMessage(result);
			return;
		}
		if (session.deviceId === id) {
			clearPairing();
			notice = `Revoked ${id}. This desktop's stored token was cleared; pair again to reconnect.`;
			return;
		}
		notice = `Revoked ${id}. Its token stops working on the next request.`;
		await load();
	}
</script>

<div class="space-y-4">
	<div class="flex items-center justify-between gap-2">
		<p class="text-sm text-muted-foreground">Tokens issued by the laptop agent. Scopes are granted at the PC terminal.</p>
		<Button variant="outline" size="sm" onclick={() => void load()} disabled={loading}>
			<RefreshCw class="size-3.5" aria-hidden="true" /> Refresh
		</Button>
	</div>

	{#if !session.token}
		<Alert.Root>
			<Monitor class="size-4" />
			<Alert.Title>Unpaired</Alert.Title>
			<Alert.Description>Pair this desktop to read and manage device tokens.</Alert.Description>
		</Alert.Root>
	{:else}
		{#if errorText}<Alert.Root variant="destructive"><CircleExclamationPoint class="size-4" /><Alert.Title>Request failed</Alert.Title><Alert.Description>{errorText}</Alert.Description></Alert.Root>{/if}
		{#if notice}<Alert.Root><Badge variant="default">done</Badge><Alert.Title>Updated</Alert.Title><Alert.Description>{notice}</Alert.Description></Alert.Root>{/if}
		{#if rotatedToken}
			<Alert.Root>
				<Badge variant="outline">shown once</Badge>
				<Alert.Title>New token for this desktop</Alert.Title>
				<Alert.Description>
					Copy it now if you need it elsewhere. It is already saved in this app.
					<code class="mt-1 block break-all font-mono text-xs text-foreground">{rotatedToken}</code>
				</Alert.Description>
			</Alert.Root>
		{/if}

		{#if loading}
			<div class="space-y-2">{#each [0, 1, 2] as i (i)}<Skeleton class="h-20 w-full" />{/each}</div>
		{:else if devices.length === 0}
			<Card.Root><Card.Content class="py-10 text-center text-sm text-muted-foreground">No devices have been paired yet.</Card.Content></Card.Root>
		{:else}
			<div class="space-y-2">
				{#each devices as device (device.id)}
					<Card.Root>
						<Card.Content class="flex flex-wrap items-center justify-between gap-3 py-4">
							<div class="space-y-1">
								<div class="flex flex-wrap items-center gap-2">
									<span class="font-mono text-sm font-semibold">{device.name}</span>
									<Badge variant={device.state === 'enabled' ? 'default' : device.state === 'revoked' ? 'destructive' : 'secondary'}>{device.state}</Badge>
									{#if device.id === session.deviceId}<Badge variant="outline">this desktop</Badge>{/if}
								</div>
								<p class="font-mono text-xs text-muted-foreground">
									{device.id} · scopes {device.scopes.join(', ') || 'none'} · created {formatClock(device.created_at)} · seen {formatClock(device.last_seen_at)}
								</p>
							</div>
							<div class="flex gap-2">
								<Button size="sm" variant="outline" disabled={busyId !== null || device.id !== session.deviceId} onclick={() => void rotate(device.id)}>
									<RotateCcw class="size-3.5" aria-hidden="true" /> Rotate token
								</Button>
								<Button size="sm" variant="destructive" disabled={busyId !== null || device.state === 'revoked'} onclick={() => void revoke(device.id)}>
									<Trash class="size-3.5" aria-hidden="true" /> Revoke
								</Button>
							</div>
						</Card.Content>
					</Card.Root>
				{/each}
			</div>
		{/if}
	{/if}
</div>
