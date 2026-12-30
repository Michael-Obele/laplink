<script lang="ts">
	import { onMount } from 'svelte';
	import * as Alert from '$lib/components/ui/alert/index.js';
	import * as Card from '$lib/components/ui/card/index.js';
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import { apiRequest, errorMessage } from '$lib/api.ts';
	import { session, syncSession } from '$lib/session.svelte.ts';
	import { needsConfirm, POWER_ARGV, POWER_EFFECT, POWER_LABEL } from '$lib/frames.ts';
	import { CircleCheck, CircleExclamationPoint, Power } from '@lucide/svelte';

	const ACTIONS = ['sleep', 'lock', 'reboot', 'shutdown'] as const;
	type Action = (typeof ACTIONS)[number];
	type PowerResponse = { action: string; command: string[]; spawned: boolean; dry_run?: boolean };

	let selected = $state<Action | null>(null);
	let typed = $state('');
	let busy = $state(false);
	let notice = $state('');
	let errorText = $state('');
	let lastCommand = $state<string[]>([]);
	let lastSpawned = $state<boolean | null>(null);

	onMount(() => { syncSession(); });

	const hasControl = $derived(session.scopes.includes('control'));
	const confirmOk = $derived(selected !== null && (!needsConfirm(selected) || typed.trim() === 'confirm'));

	function open(action: Action): void {
		if (!hasControl) return;
		selected = action;
		typed = '';
		errorText = '';
	}

	async function execute(): Promise<void> {
		if (!hasControl || !selected || !confirmOk) return;
		const action = selected;
		busy = true;
		errorText = '';
		notice = '';
		const result = await apiRequest<PowerResponse>(`/power/${action}`, {
			method: 'POST',
			body: needsConfirm(action) ? { confirm: typed.trim() } : undefined
		});
		busy = false;
		if (!result.ok || !result.data) {
			errorText = errorMessage(result);
			return;
		}
		lastCommand = result.data.command;
		lastSpawned = result.data.spawned;
		notice = result.data.spawned
			? `Spawned on laptop: ${result.data.command.join(' ')}`
			: `Dry run on laptop — nothing was spawned. Command: ${result.data.command.join(' ')}`;
		selected = null;
		typed = '';
	}
</script>

<div class="space-y-4">
	{#if !hasControl}
		<Alert.Root>
			<Power class="size-4" />
			<Alert.Title>Control scope not recorded</Alert.Title>
			<Alert.Description>The agent refuses power endpoints without control scope. Scopes are granted at the PC terminal only.</Alert.Description>
		</Alert.Root>
	{/if}
	{#if errorText}<Alert.Root variant="destructive"><CircleExclamationPoint class="size-4" /><Alert.Title>Power action refused</Alert.Title><Alert.Description>{errorText}</Alert.Description></Alert.Root>{/if}
	{#if notice}<Alert.Root><CircleCheck class="size-4" /><Alert.Title>Result</Alert.Title><Alert.Description>{notice}</Alert.Description></Alert.Root>{/if}

	<div class="grid gap-3 sm:grid-cols-2">
		{#each ACTIONS as action (action)}
			<Card.Root>
				<Card.Header class="pb-2">
					<div class="flex items-center justify-between gap-2">
						<Card.Title class="text-base">{POWER_LABEL[action]}</Card.Title>
						<Badge variant={needsConfirm(action) ? 'destructive' : 'secondary'}>{needsConfirm(action) ? 'typed confirm' : 'confirm dialog'}</Badge>
					</div>
					<Card.Description>{POWER_EFFECT[action]}</Card.Description>
				</Card.Header>
				<Card.Content class="space-y-3">
					<p class="rounded border border-border bg-background px-2.5 py-1.5 font-mono text-xs">{POWER_ARGV[action].join(' ')}</p>
					<Button size="sm" variant={needsConfirm(action) ? 'destructive' : 'default'} disabled={!hasControl} onclick={() => open(action)}>{POWER_LABEL[action]}</Button>
				</Card.Content>
			</Card.Root>
		{/each}
	</div>

	{#if lastCommand.length > 0}
		<p class="font-mono text-xs text-muted-foreground">Last agent command: {lastCommand.join(' ')} (spawned: {lastSpawned ? 'yes' : 'no, dry run'})</p>
	{/if}
	<p class="text-xs text-muted-foreground">
		The dialog names the exact allowlisted argv. There is no preview endpoint: POST executes only when power_enabled is true on the laptop, so by default this is a dry run.
	</p>
</div>

<Dialog.Root open={selected !== null} onOpenChange={(open) => { if (!open) { selected = null; typed = ''; } }}>
	<Dialog.Content class="sm:max-w-md">
		{#if selected}
			<Dialog.Header>
				<Dialog.Title>Confirm {POWER_LABEL[selected]}</Dialog.Title>
				<Dialog.Description>{POWER_EFFECT[selected]}</Dialog.Description>
			</Dialog.Header>
			<div class="space-y-3 py-2 text-sm">
				<div>
					<p class="text-xs text-muted-foreground">Exact argv the agent will run:</p>
					<p class="mt-1 rounded border border-border bg-background px-2.5 py-2 font-mono text-xs">{POWER_ARGV[selected].join(' ')}</p>
				</div>
				{#if selected === 'lock'}
					<p class="text-xs text-muted-foreground">Lock falls back to xdg-screensaver when no loginctl session exists. If neither is available nothing runs.</p>
				{/if}
				{#if needsConfirm(selected)}
					<div class="grid gap-2">
						<Label for="power-confirm">Type confirm to enable this action</Label>
						<Input id="power-confirm" bind:value={typed} placeholder="confirm" />
					</div>
				{/if}
				{#if errorText}<p class="text-xs text-destructive">{errorText}</p>{/if}
			</div>
			<Dialog.Footer>
				<Button variant="outline" onclick={() => { selected = null; typed = ''; }}>Cancel</Button>
				<Button variant={needsConfirm(selected) ? 'destructive' : 'default'} disabled={!hasControl || !confirmOk || busy} onclick={() => void execute()}>
					{busy ? 'Working…' : POWER_LABEL[selected]}
				</Button>
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
