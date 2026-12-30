<script lang="ts">
	import { onMount } from 'svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { apiRequest, errorMessage } from '#lib/api.ts';
	import { isConfirmWord, needsConfirm, POWER_ARGV, POWER_EFFECT, POWER_LABEL } from '#lib/frames.ts';
	import { hydrateSession, session } from '#lib/session.svelte.ts';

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

	onMount(() => { void hydrateSession(); });

	const dialogOpen = $derived(selected !== null);
	const confirmOk = $derived(selected !== null && (!needsConfirm(selected) || isConfirmWord(typed)));
	const hasControl = $derived(session.scopes.includes('control'));

	function open(action: Action): void {
		selected = action;
		typed = '';
		errorText = '';
	}

	async function execute(): Promise<void> {
		if (!selected || !confirmOk) return;
		const action = selected;
		busy = true;
		errorText = '';
		notice = '';
		const body = needsConfirm(action) ? { confirm: typed.trim() } : undefined;
		const result = await apiRequest<PowerResponse>('/power/' + action, { method: 'POST', token: session.token, body });
		busy = false;
		if (!result.ok || !result.data) {
			errorText = errorMessage(result.code, result.message);
			return;
		}
		lastCommand = result.data.command;
		lastSpawned = result.data.spawned;
		notice = result.data.spawned
			? 'Spawned on the laptop: ' + result.data.command.join(' ')
			: 'Dry run on the laptop: nothing was spawned. Command was ' + result.data.command.join(' ');
		selected = null;
		typed = '';
	}
</script>

<div class="space-y-3">

	<div class="grid gap-3 sm:grid-cols-2">
		{#each ACTIONS as action (action)}
			<div class="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
				<div class="flex items-center justify-between gap-2">
					<h2 class="text-sm font-semibold text-slate-100">{POWER_LABEL[action]}</h2>
					<Badge variant={needsConfirm(action) ? 'destructive' : 'secondary'}>{needsConfirm(action) ? 'typed confirm' : 'confirm dialog'}</Badge>
				</div>
				<p class="mt-1 text-xs leading-relaxed text-slate-400">{POWER_EFFECT[action]}</p>
				<p class="mt-2 font-mono text-[11px] text-slate-300">{POWER_ARGV[action].join(' ')}</p>
				<p class="mt-1 text-[11px] text-slate-500">POST /power/{action}, control scope required.</p>
				<div class="mt-3">
					<Button size="sm" variant={needsConfirm(action) ? 'destructive' : 'default'} onclick={() => open(action)}>{POWER_LABEL[action]}</Button>
				</div>
			</div>
		{/each}
	</div>

	{#if !hasControl}
		<p class="rounded-md border border-amber-900/60 bg-amber-950/20 p-2 text-[11px] text-amber-200">
			This device has no recorded control scope. The agent refuses these endpoints without it; scopes are granted at the PC terminal only.
		</p>
	{/if}
	{#if notice}<p class="rounded-md border border-emerald-900 bg-emerald-950/30 p-2 text-xs text-emerald-200">{notice}</p>{/if}
	{#if errorText}<p class="rounded-md border border-red-900 bg-red-950/30 p-2 text-xs text-red-200">{errorText}</p>{/if}
	{#if lastCommand.length > 0}
		<p class="font-mono text-[11px] text-slate-400">Last agent command: {lastCommand.join(' ')} (spawned: {lastSpawned ? 'yes' : 'no, dry run'})</p>
	{/if}
	<p class="text-[11px] leading-relaxed text-slate-500">
		The dialog names the exact argv from the agent allowlist. There is no preview endpoint: a POST executes when power is enabled on the laptop, so the response command is shown verbatim after the call.
		After sleep, reboot or shutdown the stream dies and the dashboard shows the offline snapshot with its age.
	</p>
</div>

<Dialog.Root open={dialogOpen} onclose={() => { selected = null; typed = ''; }}>
	{#if selected}
		<Dialog.Header>
			<Dialog.Title>{POWER_LABEL[selected]}</Dialog.Title>
			<Dialog.Description>{POWER_EFFECT[selected]}</Dialog.Description>
		</Dialog.Header>
		<div class="space-y-2 text-xs text-slate-300">
			<p>Exact command the agent will run:</p>
			<p class="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-[11px] text-slate-100">{POWER_ARGV[selected].join(' ')}</p>
			{#if selected === 'lock'}
				<p class="text-amber-300">Lock falls back to xdg-screensaver lock when no loginctl session exists. If neither is available the agent returns power_lock_unavailable and nothing runs.</p>
			{/if}
			{#if needsConfirm(selected)}
				<div>
					<label class="font-medium text-slate-400" for="power-confirm">Type confirm to enable this action</label>
					<Input id="power-confirm" bind:value={typed} placeholder="confirm" />
				</div>
			{/if}
			{#if errorText}<p class="text-red-300">{errorText}</p>{/if}
		</div>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => { selected = null; typed = ''; }}>Cancel</Button>
			<Button variant={needsConfirm(selected) ? 'destructive' : 'default'} disabled={!confirmOk || busy} onclick={execute}>
				{busy ? 'Working...' : POWER_LABEL[selected]}
			</Button>
		</Dialog.Footer>
	{/if}
</Dialog.Root>