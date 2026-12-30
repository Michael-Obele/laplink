<script lang="ts">
	import { onMount } from 'svelte';
	import { Button, Card, Dialog, Progress, Snackbar, TextField } from 'material/svelte';
	import Notice from '#lib/components/Notice.svelte';
	import { apiRequest, errorMessage } from '#lib/api.ts';
	import { isConfirmWord, needsConfirm, POWER_ARGV, POWER_EFFECT, POWER_LABEL } from '#lib/frames.ts';
	import { hydrateSession, session } from '#lib/session.svelte.ts';
	import { icons } from '#lib/nav.ts';

	const ACTIONS = ['sleep', 'lock', 'reboot', 'shutdown'] as const;
	type Action = (typeof ACTIONS)[number];
	type PowerResponse = { action: string; command: string[]; spawned: boolean; dry_run?: boolean };

	let selected = $state<Action | null>(null);
	let typed = $state('');
	let busy = $state(false);
	let notice = $state('');
	let noticeOpen = $state(false);
	let errorText = $state('');
	let lastCommand = $state<string[]>([]);
	let lastSpawned = $state<boolean | null>(null);

	onMount(() => { void hydrateSession(); });

	const dialogOpen = $derived(selected !== null);
	const confirmOk = $derived(selected !== null && (!needsConfirm(selected) || isConfirmWord(typed)));
	const hasControl = $derived(session.scopes.includes('control'));
	const confirmInvalid = $derived(selected !== null && needsConfirm(selected) && typed.length > 0 && !confirmOk);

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
		noticeOpen = true;
	}
</script>

<div class="space-y-4">
	<div class="grid gap-4 sm:grid-cols-2">
		{#each ACTIONS as action (action)}
			<Card variant="outlined" headline={POWER_LABEL[action]}>
				{#snippet headerAction()}
					<span
						class="rounded-pill px-3 py-1 text-label-medium font-medium"
						class:bg-error-container={needsConfirm(action)}
						class:text-on-error-container={needsConfirm(action)}
						class:bg-secondary-container={!needsConfirm(action)}
						class:text-on-secondary-container={!needsConfirm(action)}
					>{needsConfirm(action) ? 'typed confirm' : 'confirm dialog'}</span>
				{/snippet}
				<p class="text-body-large text-on-surface-variant">{POWER_EFFECT[action]}</p>
				<p class="mt-2 rounded-tile bg-surface-container-low px-3 py-2 font-mono text-body-medium">{POWER_ARGV[action].join(' ')}</p>
				<p class="mt-2 text-body-medium text-on-surface-variant">POST /power/{action}, control scope required.</p>
				{#snippet actions()}
					<Button
						size="m"
						variant={needsConfirm(action) ? 'filled' : 'tonal'}
						icon={icons.power}
						disabled={!hasControl}
						onclick={() => open(action)}
					>{POWER_LABEL[action]}</Button>
				{/snippet}
			</Card>
		{/each}
	</div>

	{#if !hasControl}
		<Notice tone="warning" message="This device has no recorded control scope. The agent refuses these endpoints without it; scopes are granted at the PC terminal only." />
	{/if}
	{#if errorText}<Notice tone="error" message={errorText} />{/if}
	{#if lastCommand.length > 0}
		<Notice tone="info" label="Last agent command" message={`${lastCommand.join(' ')} (spawned: ${lastSpawned ? 'yes' : 'no, dry run'})`} />
	{/if}
	<p class="text-body-medium text-on-surface-variant">
		The dialog names the exact argv from the agent allowlist. There is no preview endpoint: a POST executes when power is enabled on the laptop, so the response command is shown verbatim after the call.
		After sleep, reboot or shutdown the stream dies and the dashboard shows the offline snapshot with its age.
	</p>
</div>

<Dialog
	open={dialogOpen}
	onclose={() => { selected = null; typed = ''; }}
	headline={selected ? POWER_LABEL[selected] : ''}
	subtitle={selected ? POWER_EFFECT[selected] : ''}
>
	{#if selected}
		<p class="text-body-large text-on-surface">Exact command the agent will run:</p>
		<p class="mt-2 rounded-tile bg-surface-container-high px-4 py-3 font-mono text-body-medium">{POWER_ARGV[selected].join(' ')}</p>
		{#if selected === 'lock'}
			<p class="mt-2 text-body-medium text-on-tertiary-container">
				Lock falls back to xdg-screensaver lock when no loginctl session exists. If neither is available the agent returns power_lock_unavailable and nothing runs.
			</p>
		{/if}
		{#if needsConfirm(selected)}
			<div class="mt-4">
				<TextField
					label="Type confirm"
					bind:value={typed}
					supportingText={confirmInvalid ? 'Type the exact word confirm to enable this action.' : 'This action is destructive and needs typed confirmation.'}
					error={confirmInvalid}
				/>
			</div>
		{/if}
		{#if busy}
			<div class="mt-4"><Progress indeterminate ariaLabel="Running power command" /></div>
		{/if}
		{#if errorText}<div class="mt-4"><Notice tone="error" message={errorText} /></div>{/if}
	{/if}
	{#snippet actions()}
		<Button variant="text" size="m" onclick={() => { selected = null; typed = ''; }}>Cancel</Button>
		<Button variant="filled" size="m" disabled={!confirmOk || busy} loading={busy} onclick={execute}>
			{selected ? POWER_LABEL[selected] : 'Confirm'}
		</Button>
	{/snippet}
</Dialog>

<Snackbar open={noticeOpen} onclose={() => (noticeOpen = false)} message={notice} duration="long" dismissible />
