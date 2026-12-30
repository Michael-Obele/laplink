<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { Button, Card, Dialog, Progress, Snackbar } from 'material/svelte';
	import Notice from '#lib/components/Notice.svelte';
	import { apiRequest, errorMessage } from '#lib/api.ts';
	import { formatClock } from '#lib/format.ts';
	import { clearPaired, hydrateSession, session, setPaired } from '#lib/session.svelte.ts';
	import { icons } from '#lib/nav.ts';
	import type { Device } from '#lib/types.ts';

	let devices = $state<Device[]>([]);
	let loading = $state(true);
	let errorText = $state('');
	let notice = $state('');
	let noticeOpen = $state(false);
	let revokeTarget = $state<Device | null>(null);
	let busy = $state(false);
	let rotatedToken = $state('');

	function tell(message: string): void {
		notice = message;
		noticeOpen = true;
	}

	async function load(): Promise<void> {
		loading = true;
		errorText = '';
		const result = await apiRequest<{ devices: Device[] }>('/devices', { token: session.token });
		loading = false;
		if (!result.ok || !result.data || !Array.isArray(result.data.devices)) {
			errorText = errorMessage(result.code, result.message || 'Invalid device list response.');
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
			tell('This device was revoked. Its local token is cleared; pair again to reconnect.');
			devices = devices.filter((d) => d.id !== target.id);
			return;
		}
		tell('Revoked ' + target.name + '.');
		await load();
	}

	async function rotateSelf(): Promise<void> {
		const id = session.deviceId;
		if (!session.token || !id) return;
		busy = true;
		errorText = '';
		rotatedToken = '';
		const result = await apiRequest<{ id: string; token: string }>('/devices/' + encodeURIComponent(id) + '/rotate', {
			method: 'POST', token: session.token
		});
		busy = false;
		if (!result.ok || !result.data?.token) {
			errorText = errorMessage(result.code, result.message || 'Invalid rotate response.');
			return;
		}
		await setPaired(result.data.token, result.data.id ?? id, [...session.scopes]);
		rotatedToken = result.data.token;
		tell('Device token rotated and saved locally. The old token no longer works.');
	}

	onMount(() => { void hydrateSession().then(load); });

	const dialogOpen = $derived(revokeTarget !== null);
</script>

<div class="space-y-4">
	{#if rotatedToken}
		<Card variant="filled" headline="New device token">
			<p class="text-body-medium text-on-surface-variant">Shown once. Saved locally on this device; the old token no longer works.</p>
			<p class="mt-2 break-all font-mono text-body-medium">{rotatedToken}</p>
			{#snippet actions()}
				<Button variant="text" size="m" onclick={() => { rotatedToken = ''; }}>Hide token</Button>
			{/snippet}
		</Card>
	{/if}

	<Card variant="outlined" headline="Devices">
		{#snippet headerAction()}
			<Button variant="outlined" size="m" icon={icons.refresh} onclick={load} disabled={loading}>
				{loading ? 'Loading' : 'Refresh'}
			</Button>
		{/snippet}

		<p class="mb-4 text-body-medium text-on-surface-variant">Every token the agent knows. Scope changes happen only at the PC terminal (laplink admin devices confirm).</p>
		{#if !session.token}
			<Notice tone="info" message="No device token yet." />
			<div class="mt-2">
				<Button size="m" onclick={() => goto('/pair')}>Open pairing</Button>
			</div>
		{/if}
		{#if errorText}<div class="mt-4"><Notice tone="error" message={errorText} /></div>{/if}

		{#if loading}
			<div class="mt-4 flex items-center gap-3">
				<Progress variant="circular" indeterminate size={32} ariaLabel="Loading devices" />
				<span class="text-body-large text-on-surface-variant">Loading devices…</span>
			</div>
		{:else if devices.length === 0 && !errorText}
			<div class="mt-4"><Notice tone="info" message="No devices listed. Pending devices appear here before PC confirm." /></div>
		{:else}
			<div class="mt-4 space-y-2">
				{#each devices as device (device.id)}
					<Card variant="filled" headline={device.name} subhead={device.id}>
						{#snippet headerAction()}
							<span
								class="rounded-pill px-3 py-1 text-label-medium font-medium"
								class:bg-primary-container={device.state === 'enabled'}
								class:text-on-primary-container={device.state === 'enabled'}
								class:bg-error-container={device.state !== 'enabled' && Boolean(device.revoked_at)}
								class:text-on-error-container={device.state !== 'enabled' && Boolean(device.revoked_at)}
								class:bg-surface-container-highest={device.state !== 'enabled' && !device.revoked_at}
								class:text-on-surface-variant={device.state !== 'enabled' && !device.revoked_at}
							>{device.state}</span>
						{/snippet}
						<p class="text-body-medium text-on-surface-variant">
							created {formatClock(device.created_at)} · last seen {device.last_seen_at ? formatClock(device.last_seen_at) : 'never'}
						</p>
						{#if device.id === session.deviceId}
							<p class="mt-2 font-medium text-primary">This device</p>
						{/if}
						<div class="mt-2 flex flex-wrap gap-2">
							{#each device.scopes as scope (scope)}
								<span class="rounded-pill bg-secondary-container px-3 py-1 text-label-medium text-on-secondary-container">{scope}</span>
							{:else}
								<span class="text-body-medium text-on-surface-variant">no scopes</span>
							{/each}
						</div>
						{#if device.revoked_at}
							<p class="mt-2 font-mono text-label-medium text-on-surface-variant">revoked {formatClock(device.revoked_at)}</p>
						{/if}
						{#snippet actions()}
							{#if !device.revoked_at}
								{#if device.id === session.deviceId && session.token}
									<Button variant="outlined" size="m" loading={busy} disabled={busy} onclick={rotateSelf}>Rotate token</Button>
								{/if}
								<Button variant="text" size="m" onclick={() => { revokeTarget = device; }}>Revoke</Button>
							{/if}
						{/snippet}
					</Card>
				{/each}
			</div>
		{/if}
	</Card>
</div>

<Dialog
	open={dialogOpen}
	onclose={() => { revokeTarget = null; }}
	headline={revokeTarget ? `Revoke ${revokeTarget.name}?` : 'Revoke device?'}
>
	<p class="text-body-large text-on-surface-variant">
		Its token stops working on the next request.
		{#if revokeTarget?.id === session.deviceId}This is this device: the local token will be cleared and you will return to pairing.{/if}
	</p>
	{#snippet actions()}
		<Button variant="text" size="m" onclick={() => { revokeTarget = null; }}>Cancel</Button>
		<Button variant="filled" size="m" loading={busy} disabled={busy} onclick={revoke}>Revoke device</Button>
	{/snippet}
</Dialog>

<Snackbar open={noticeOpen} onclose={() => (noticeOpen = false)} message={notice} duration="long" dismissible />
