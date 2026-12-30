<script lang="ts">
	import { onMount } from 'svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { apiRequest, commitTypedBase, errorMessage, saveBase } from '#lib/api.ts';
	import { clearPaired, hydrateSession, session, setPaired } from '#lib/session.svelte.ts';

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

	let pollTimer: ReturnType<typeof setInterval> | null = null;
	let stopped = false;

	onMount(() => {
		void hydrateSession().then(() => { baseUrl = session.base; });
		return () => { stopped = true; stopPoll(); };
	});

	function stopPoll(): void {
		if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
	}

	function parsePayload(): boolean {
		const from = payloadText.indexOf('{');
		const to = payloadText.lastIndexOf('}');
		if (from < 0 || to <= from) {
			message = 'No JSON payload found. Paste the qr_payload line printed by laplink admin pair start on the laptop.';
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
			message = 'The pasted payload is not valid JSON.';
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
			message = 'Paste the qr_payload from the laptop, or fill the session id and secret fields.';
			return;
		}
		stage = 'starting';
		message = '';
		const result = await apiRequest('/devices/pair/start', {
			method: 'POST',
			body: { session_id: sessionId, secret }
		});
		if (!result.ok) {
			stage = 'idle';
			message = errorMessage(result.code, result.message);
			return;
		}
		stage = 'started';
		message = 'Pairing started. Type the six-digit code shown on the laptop and submit it.';
	}

	async function pollOnce(): Promise<void> {
		if (stopped || !pendingToken) return;
		const query = new URLSearchParams({ secret });
		const result = await apiRequest<{ state: string; device_id?: string; scopes?: string[] }>(
			'/devices/pair/' + encodeURIComponent(sessionId) + '?' + query.toString()
		);
		if (!result.ok || !result.data) {
			message = errorMessage(result.code, result.message);
			return;
		}
		if (result.data.state === 'enabled') {
			stopPoll();
			await setPaired(pendingToken, result.data.device_id ?? pendingDeviceId, result.data.scopes ?? []);
			stage = 'enabled';
			message = 'This device is enabled. The scope chips below are the set granted at the PC terminal.';
		} else if (result.data.state === 'dead') {
			stopPoll();
			stage = 'dead';
			message = 'Pairing session is dead or expired. Run laplink admin pair start on the laptop again.';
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
			message = errorMessage(result.code, result.message);
			return;
		}
		pendingToken = result.data.token;
		pendingDeviceId = result.data.device_id;
		await setPaired(pendingToken, pendingDeviceId, []);
		stage = 'pending';
		message = 'Token minted and stored in IndexedDB on this device. Waiting for the owner to confirm at the PC terminal.';
		stopPoll();
		pollTimer = setInterval(() => { void pollOnce(); }, 2000);
		void pollOnce();
	}

	async function savePastedToken(): Promise<void> {
		commitTypedBaseUrl();
		const token = tokenText.trim();
		if (!token) { message = 'Paste a device token first.'; return; }
		await setPaired(token, pasteDeviceId.trim(), []);
		const result = await apiRequest('/status', { token });
		if (result.ok) {
			stage = 'enabled';
			message = 'Token saved locally and verified against GET /status. A pasted token carries no scope list; scopes granted by code pairing are learned from the poll response.';
		} else {
			message = 'Token saved locally, but GET /status refused it: ' + errorMessage(result.code, result.message);
		}
	}

	const stageLabel = $derived(stage);
</script>

<div class="grid gap-3 lg:grid-cols-2">
	<Card.Root>
		<Card.Header>
			<div>
				<Card.Title>Pair this device</Card.Title>
				<Card.Description>
					On the laptop run laplink admin pair start, then paste its qr_payload line here.
					The six-digit code is confirmed at the PC terminal; scopes are granted there only.
				</Card.Description>
			</div>
			<Badge variant={stage === 'enabled' ? 'default' : stage === 'dead' ? 'destructive' : 'outline'}>{stageLabel}</Badge>
		</Card.Header>
		<Card.Content class="space-y-3 text-sm">
			<div>
				<label class="text-xs font-medium text-slate-400" for="pair-payload">qr_payload from the laptop</label>
				<textarea
					id="pair-payload"
					bind:value={payloadText}
					rows="3"
					placeholder={'qr_payload: {"session_id":"ses_...","secret":"...","address":"127.0.0.1","port":4319}'}
					class="mt-1 w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus-visible:outline-2 focus-visible:outline-sky-500"
				></textarea>
			</div>
			<div class="grid gap-2 sm:grid-cols-2">
				<div>
					<label class="text-xs font-medium text-slate-400" for="pair-session">Session id</label>
					<Input id="pair-session" bind:value={sessionId} placeholder="ses_..." />
				</div>
				<div>
					<label class="text-xs font-medium text-slate-400" for="pair-secret">Pairing secret</label>
					<Input id="pair-secret" bind:value={secret} placeholder="from the laptop output" />
				</div>
				<div>
					<label class="text-xs font-medium text-slate-400" for="pair-code">Six-digit code</label>
					<Input id="pair-code" bind:value={code} placeholder="shown on the laptop" />
				</div>
				<div>
					<label class="text-xs font-medium text-slate-400" for="pair-name">Device name</label>
					<Input id="pair-name" bind:value={name} />
				</div>
			</div>
			<div>
				<label class="text-xs font-medium text-slate-400" for="pair-base">Agent base URL (local only)</label>
				<Input id="pair-base" bind:value={baseUrl} placeholder="same origin" />
				<p class="mt-1 text-[11px] text-slate-500">Stored in localStorage as laplink_base. The payload address and port prefill this when present.</p>
			</div>
			{#if message}<p class="rounded-md border border-slate-700 bg-slate-950/60 p-2 text-xs text-slate-200">{message}</p>{/if}
			<div class="flex flex-wrap gap-2">
				<Button size="sm" onclick={startPairing} disabled={stage === 'starting'}>{stage === 'starting' ? 'Starting...' : 'Start pairing'}</Button>
				<Button size="sm" variant="outline" onclick={submitCode} disabled={stage !== 'started' && stage !== 'submitting'}>{stage === 'submitting' ? 'Submitting...' : 'Submit code'}</Button>
			</div>
			<p class="text-[11px] leading-relaxed text-slate-500">
				States: start sends session_id and secret, submit sends the code, then this page polls
				GET /devices/pair/:session every 2 seconds until the device is enabled or the session dies.
				A pending token unlocks nothing until the owner confirms it.
			</p>
		</Card.Content>
	</Card.Root>

	<div class="space-y-3">
		<Card.Root>
			<Card.Header>
				<div><Card.Title>Current device</Card.Title><Card.Description>Token and scopes live in IndexedDB on this browser only.</Card.Description></div>
			</Card.Header>
			<Card.Content class="space-y-2 text-xs text-slate-300">
				{#if session.token}
					<p><span class="text-slate-500">Device id</span> <span class="font-mono">{session.deviceId || 'not recorded (pasted token)'}</span></p>
					<div class="flex flex-wrap items-center gap-1.5">
						<span class="text-slate-500">Scopes</span>
						{#each session.scopes as scope (scope)}<Badge>{scope}</Badge>{/each}
						{#if session.scopes.length === 0}<span>none recorded yet</span>{/if}
					</div>
					<Button size="sm" variant="outline" onclick={() => { void clearPaired().then(() => { stage = 'idle'; message = 'Local token cleared. Pair again to reconnect.'; }); }}>Clear local token</Button>
				{:else}
					<p class="text-slate-400">No token stored yet. Pair by code above, or paste an existing token.</p>
				{/if}
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header>
				<div><Card.Title>Paste an existing token</Card.Title><Card.Description>For a token already confirmed at the PC terminal.</Card.Description></div>
			</Card.Header>
			<Card.Content class="space-y-2 text-sm">
				<div>
					<label class="text-xs font-medium text-slate-400" for="pair-token">Device token</label>
					<Input id="pair-token" bind:value={tokenText} placeholder="llp_..." />
				</div>
				<div>
					<label class="text-xs font-medium text-slate-400" for="pair-token-device">Device id (optional)</label>
					<Input id="pair-token-device" bind:value={pasteDeviceId} placeholder="dev_..." />
				</div>
				<Button size="sm" variant="outline" onclick={savePastedToken}>Save token locally</Button>
			</Card.Content>
		</Card.Root>
	</div>
</div>