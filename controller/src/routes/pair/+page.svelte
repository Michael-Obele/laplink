<script lang="ts">
	import { onMount } from 'svelte';
	import { Button, Card, Snackbar, TextField } from 'material/svelte';
	import Notice from '#lib/components/Notice.svelte';
	import { apiRequest, commitTypedBase, errorMessage, saveBase } from '#lib/api.ts';
	import { clearPaired, hydrateSession, session, setPaired } from '#lib/session.svelte.ts';
	import { icons } from '#lib/nav.ts';

	type Stage = 'idle' | 'starting' | 'started' | 'submitting' | 'pending' | 'enabled' | 'dead';

	let stage = $state<Stage>('idle');
	let payloadText = $state('');
	let sessionId = $state('');
	let secret = $state('');
	let code = $state('');
	let name = $state('Laplink controller');
	let baseUrl = $state('');
	let message = $state('');
	let tokenText = $state('');
	let pasteDeviceId = $state('');
	let pendingToken = $state<string | null>(null);
	let pendingDeviceId = $state('');
	let fieldError = $state(false);
	let tokenError = $state(false);
	let noticeOpen = $state(false);

	let pollTimer: ReturnType<typeof setInterval> | null = null;
	let stopped = false;

	onMount(() => {
		void hydrateSession().then(() => { baseUrl = session.base; });
		return () => { stopped = true; stopPoll(); };
	});

	function stopPoll(): void {
		if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
	}

	function tell(text: string): void {
		message = text;
		noticeOpen = true;
	}

	function parsePayload(): boolean {
		const from = payloadText.indexOf('{');
		const to = payloadText.lastIndexOf('}');
		if (from < 0 || to <= from) {
			tell('No JSON payload found. Paste the qr_payload line printed by laplink admin pair start on the laptop.');
			return false;
		}
		try {
			const parsed = JSON.parse(payloadText.slice(from, to + 1)) as Record<string, unknown>;
			if (typeof parsed.session_id === 'string') sessionId = parsed.session_id;
			if (typeof parsed.secret === 'string') secret = parsed.secret;
			if (typeof parsed.address === 'string' && typeof parsed.port === 'number') {
				baseUrl = 'http://' + parsed.address + ':' + String(parsed.port);
				session.base = saveBase(baseUrl);
			}
			return true;
		} catch {
			tell('The pasted payload is not valid JSON.');
			return false;
		}
	}

	// Persist a manually typed base URL before any network call, through the
	// same saveBase path the payload flow uses (commitTypedBase also maps an
	// empty field to the current origin).
	function commitTypedBaseUrl(): void {
		session.base = commitTypedBase(baseUrl);
		baseUrl = session.base;
	}

	async function startPairing(): Promise<void> {
		if (payloadText.trim() && !parsePayload()) return;
		commitTypedBaseUrl();
		if (!sessionId || !secret) {
			fieldError = true;
			tell('Paste the qr_payload from the laptop, or fill the session id and secret fields.');
			return;
		}
		fieldError = false;
		stage = 'starting';
		message = '';
		const result = await apiRequest('/devices/pair/start', {
			method: 'POST',
			body: { session_id: sessionId, secret }
		});
		if (!result.ok) {
			stage = 'idle';
			tell(errorMessage(result.code, result.message));
			return;
		}
		stage = 'started';
		tell('Pairing started. Type the six-digit code shown on the laptop and submit it.');
	}

	async function pollOnce(): Promise<void> {
		if (stopped || !pendingToken) return;
		const query = new URLSearchParams({ secret });
		const result = await apiRequest<{ state: string; device_id?: string; scopes?: string[] }>(
			'/devices/pair/' + encodeURIComponent(sessionId) + '?' + query.toString()
		);
		if (!result.ok || !result.data) {
			tell(errorMessage(result.code, result.message));
			return;
		}
		if (result.data.state === 'enabled') {
			stopPoll();
			await setPaired(pendingToken, result.data.device_id ?? pendingDeviceId, result.data.scopes ?? []);
			stage = 'enabled';
			tell('This device is enabled. The scope chips below are the set granted at the PC terminal.');
		} else if (result.data.state === 'dead') {
			stopPoll();
			stage = 'dead';
			tell('Pairing session is dead or expired. Run laplink admin pair start on the laptop again.');
		} else {
			message = 'Pending PC terminal confirm. Polling every 2 seconds.';
		}
	}

	async function submitCode(): Promise<void> {
		commitTypedBaseUrl();
		stage = 'submitting';
		message = '';
		const result = await apiRequest<{ state: string; device_id: string; token: string }>('/devices/pair/submit', {
			method: 'POST',
			body: { session_id: sessionId, secret, code: code.trim(), name }
		});
		if (!result.ok || !result.data) {
			stage = result.code === 'pairing_expired' ? 'dead' : 'started';
			tell(errorMessage(result.code, result.message));
			return;
		}
		pendingToken = result.data.token;
		pendingDeviceId = result.data.device_id;
		await setPaired(pendingToken, pendingDeviceId, []);
		stage = 'pending';
		tell('Token minted and stored in IndexedDB on this device. Waiting for the owner to confirm at the PC terminal.');
		stopPoll();
		pollTimer = setInterval(() => { void pollOnce(); }, 2000);
		void pollOnce();
	}

	async function savePastedToken(): Promise<void> {
		commitTypedBaseUrl();
		const token = tokenText.trim();
		if (!token) {
			tokenError = true;
			tell('Paste a device token first.');
			return;
		}
		tokenError = false;
		await setPaired(token, pasteDeviceId.trim(), []);
		const result = await apiRequest('/status', { token });
		if (result.ok) {
			stage = 'enabled';
			tell('Token saved locally and verified against GET /status. A pasted token carries no scope list; scopes granted by code pairing are learned from the poll response.');
		} else {
			tell('Token saved locally, but GET /status refused it: ' + errorMessage(result.code, result.message));
		}
	}

	const stageLabel = $derived(stage);
</script>

<div class="space-y-4">
	<Card variant="filled" headline="Pair this device">
		<p class="mb-4 text-body-medium text-on-surface-variant">On the laptop run laplink admin pair start, then paste its qr_payload line here. The six-digit code is confirmed at the PC terminal; scopes are granted there only.</p>
		{#snippet headerAction()}
			<span
				class="rounded-pill px-3 py-1 text-label-medium font-medium"
				class:bg-primary-container={stage === 'enabled'}
				class:text-on-primary-container={stage === 'enabled'}
				class:bg-error-container={stage === 'dead'}
				class:text-on-error-container={stage === 'dead'}
				class:bg-surface-container-highest={stage !== 'enabled' && stage !== 'dead'}
				class:text-on-surface-variant={stage !== 'enabled' && stage !== 'dead'}
			>{stageLabel}</span>
		{/snippet}

		<div class="space-y-4">
			<TextField
				type="multiline"
				rows={3}
				label="qr_payload from the laptop"
				bind:value={payloadText}
				supportingText={'Paste the full qr_payload line, e.g. {"session_id":"ses_...","secret":"..."}'}
			/>
			<div class="grid gap-4 sm:grid-cols-2">
				<TextField
					label="Session id"
					bind:value={sessionId}
					error={fieldError && !sessionId}
					supportingText={fieldError && !sessionId ? 'Session id is required to start pairing.' : 'From the laptop qr_payload.'}
				/>
				<TextField
					label="Pairing secret"
					bind:value={secret}
					error={fieldError && !secret}
					supportingText={fieldError && !secret ? 'Pairing secret is required to start pairing.' : 'From the laptop output.'}
				/>
				<TextField label="Six-digit code" bind:value={code} supportingText="Shown on the laptop." />
				<TextField label="Device name" bind:value={name} supportingText="How this phone appears in Devices." />
			</div>
			<TextField
				label="Agent base URL (local only)"
				bind:value={baseUrl}
				supportingText="Stored in localStorage as laplink_base. The payload address and port prefill this when present."
			/>
			{#if message}<Notice tone={stage === 'dead' ? 'error' : 'info'} message={message} />{/if}
		</div>

		{#snippet actions()}
			<Button size="m" loading={stage === 'starting'} disabled={stage === 'starting'} onclick={startPairing}>Start pairing</Button>
			<Button variant="outlined" size="m" loading={stage === 'submitting'} disabled={stage !== 'started' && stage !== 'submitting'} onclick={submitCode}>
				{stage === 'submitting' ? 'Submitting...' : 'Submit code'}
			</Button>
		{/snippet}
	</Card>

	<div class="space-y-4">
		<Card variant="outlined" headline="Current device" subhead="Stored in IndexedDB on this device only.">
			{#if session.token}
				<div class="space-y-2 text-body-large">
					<p><span class="text-on-surface-variant">Device id</span> <span class="font-mono">{session.deviceId || 'not recorded (pasted token)'}</span></p>
					<div class="flex flex-wrap items-center gap-2">
						<span class="text-on-surface-variant">Scopes</span>
						{#each session.scopes as scope (scope)}
							<span class="rounded-pill bg-secondary-container px-3 py-1 text-label-medium text-on-secondary-container">{scope}</span>
						{:else}
							<span class="text-body-medium text-on-surface-variant">none recorded yet</span>
						{/each}
					</div>
				</div>
				{#snippet actions()}
					<Button variant="outlined" size="m" onclick={() => { void clearPaired().then(() => { stage = 'idle'; tell('Local token cleared. Pair again to reconnect.'); }); }}>
						Clear local token
					</Button>
				{/snippet}
			{:else}
				<Notice tone="info" message="No token stored yet. Pair by code above, or paste an existing token." />
			{/if}
		</Card>

		<Card variant="outlined" headline="Paste an existing token" subhead="Confirmed at the PC terminal.">
			<div class="space-y-4">
				<TextField
					label="Device token"
					bind:value={tokenText}
					error={tokenError}
					supportingText={tokenError ? 'Paste a device token first.' : 'llp_...'}
				/>
				<TextField label="Device id (optional)" bind:value={pasteDeviceId} supportingText="dev_..." />
			</div>
			{#snippet actions()}
				<Button variant="outlined" size="m" icon={icons.pair} onclick={savePastedToken}>Save token locally</Button>
			{/snippet}
		</Card>
	</div>
</div>

<p class="mt-4 text-body-medium text-on-surface-variant">
	States: start sends session_id and secret, submit sends the code, then this page polls
	GET /devices/pair/:session every 2 seconds until the device is enabled or the session dies.
	A pending token unlocks nothing until the owner confirms it.
</p>

<Snackbar open={noticeOpen} onclose={() => (noticeOpen = false)} message={message} duration="long" dismissible />
