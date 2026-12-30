<script lang="ts">
	import { onMount } from 'svelte';
	import * as Alert from '$lib/components/ui/alert/index.js';
	import * as Card from '$lib/components/ui/card/index.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import { Separator } from '$lib/components/ui/separator/index.js';
	import { apiRequest, errorMessage, isAgentBase, setBaseUrl } from '$lib/api.ts';
	import { savePairing, session, syncSession, updateBase } from '$lib/session.svelte.ts';
	import { CircleCheck, CircleExclamationPoint, Link } from '@lucide/svelte';

	type Stage = 'idle' | 'starting' | 'started' | 'submitting' | 'pending' | 'enabled' | 'dead';

	let stage = $state<Stage>('idle');
	let baseInput = $state('');
	let payloadText = $state('');
	let sessionId = $state('');
	let secret = $state('');
	let code = $state('');
	let name = $state('Laplink Desktop');
	let message = $state('');
	let errorText = $state('');
	let pendingToken = $state<string | null>(null);
	let pollTimer: ReturnType<typeof setInterval> | null = null;
	let stopped = false;

	onMount(() => {
		syncSession();
		baseInput = session.base;
		return () => { stopped = true; stopPoll(); };
	});

	function stopPoll(): void {
		if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
	}

	function parsePayload(): boolean {
		const from = payloadText.indexOf('{');
		const to = payloadText.lastIndexOf('}');
		if (from < 0 || to <= from) {
			errorText = 'No JSON payload found. Paste the qr_payload line from laplink admin pair start.';
			return false;
		}
		try {
			const parsed = JSON.parse(payloadText.slice(from, to + 1)) as Record<string, unknown>;
			let payloadBase = '';
			if (parsed.app_url !== undefined) {
				if (typeof parsed.app_url !== 'string' || !isAgentBase(parsed.app_url)) {
					errorText = 'Pairing payload app_url must be an HTTPS Tailscale MagicDNS address ending in .ts.net, with no userinfo, path or query.';
					return false;
				}
				payloadBase = parsed.app_url;
			} else if (parsed.address !== undefined || parsed.port !== undefined) {
				payloadBase = `http://${String(parsed.address)}:${String(parsed.port)}`;
				if (!isAgentBase(payloadBase)) {
					errorText = 'Pairing payload must point at the loopback agent on port 4319 (127.0.0.1 or localhost).';
					return false;
				}
			}
			if (typeof parsed.session_id === 'string') sessionId = parsed.session_id;
			if (typeof parsed.secret === 'string') secret = parsed.secret;
			if (payloadBase) {
				baseInput = updateBase(payloadBase);
				syncSession();
			}
			return true;
		} catch {
			errorText = 'The pasted payload is not valid JSON.';
			return false;
		}
	}

	function commitBase(): boolean {
		if (!isAgentBase(baseInput)) {
			errorText = 'Base URL must be a Tailscale HTTPS MagicDNS address (https://<node>.<tailnet>.ts.net on port 443 or 8443) or loopback port 4319 (http://127.0.0.1:4319 or http://localhost:4319) for local development.';
			return false;
		}
		session.base = setBaseUrl(baseInput);
		baseInput = session.base;
		return true;
	}

	async function startPairing(): Promise<void> {
		errorText = '';
		message = '';
		if (payloadText.trim() && !parsePayload()) return;
		if (!commitBase()) return;
		if (!sessionId.trim() || !secret.trim()) {
			errorText = 'Paste the qr_payload from the laptop, or fill the session id and secret fields.';
			return;
		}
		stage = 'starting';
		const result = await apiRequest('/devices/pair/start', {
			method: 'POST',
			auth: false,
			body: { session_id: sessionId.trim(), secret: secret.trim() }
		});
		if (!result.ok) {
			stage = 'idle';
			errorText = errorMessage(result);
			return;
		}
		stage = 'started';
		message = 'Pairing started. Enter the six-digit code shown on the laptop and submit it.';
	}

	async function pollOnce(): Promise<void> {
		if (stopped || !pendingToken) return;
		const query = new URLSearchParams({ secret: secret.trim() });
		const result = await apiRequest<{ state: string; device_id?: string; scopes?: string[] }>(
			`/devices/pair/${encodeURIComponent(sessionId.trim())}?${query}`,
			{ auth: false }
		);
		if (!result.ok || !result.data) {
			errorText = errorMessage(result);
			return;
		}
		if (result.data.state === 'enabled') {
			stopPoll();
			savePairing(pendingToken, result.data.device_id ?? '', result.data.scopes ?? []);
			stage = 'enabled';
			message = `This desktop is enabled with scopes: ${(result.data.scopes ?? []).join(', ') || 'none'}.`;
		} else if (result.data.state === 'dead') {
			stopPoll();
			stage = 'dead';
			message = 'Pairing session expired. Run laplink admin pair start on the laptop again.';
		} else {
			message = 'Pending PC terminal confirm. Checking every 2 seconds.';
		}
	}

	async function submitCode(): Promise<void> {
		errorText = '';
		message = '';
		if (!commitBase()) return;
		if (!code.trim()) {
			errorText = 'Enter the six-digit code shown on the laptop.';
			return;
		}
		stage = 'submitting';
		const result = await apiRequest<{ state: string; device_id: string; token: string }>('/devices/pair/submit', {
			method: 'POST',
			auth: false,
			body: { session_id: sessionId.trim(), secret: secret.trim(), code: code.trim(), name: name.trim() || 'Laplink Desktop' }
		});
		if (!result.ok || !result.data) {
			stage = 'started';
			errorText = errorMessage(result);
			return;
		}
		pendingToken = result.data.token;
		stage = 'pending';
		message = 'Code accepted. Confirm the pending device on the laptop terminal to finish pairing.';
		stopPoll();
		pollTimer = setInterval(() => void pollOnce(), 2000);
		void pollOnce();
	}
</script>

<div class="space-y-4">
	<Card.Root>
		<Card.Header>
			<Card.Title>Pair this desktop</Card.Title>
			<Card.Description>Start pairing at the laptop with <span class="font-mono text-foreground">laplink admin pair start</span>, then paste its qr_payload below. Its Tailscale HTTPS app_url sets the normal remote connection; loopback is local dev only.</Card.Description>
		</Card.Header>
		<Card.Content class="space-y-4">
			{#if errorText}<Alert.Root variant="destructive"><CircleExclamationPoint class="size-4" /><Alert.Title>Pairing error</Alert.Title><Alert.Description>{errorText}</Alert.Description></Alert.Root>{/if}
			{#if message}<Alert.Root><CircleCheck class="size-4" /><Alert.Title>Status</Alert.Title><Alert.Description>{message}</Alert.Description></Alert.Root>{/if}

			<div class="grid gap-2">
				<Label for="pair-base">Agent base URL</Label>
				<Input id="pair-base" bind:value={baseInput} placeholder="https://<node>.<tailnet>.ts.net" aria-invalid={!isAgentBase(baseInput)} />
				<p class="text-xs text-muted-foreground">Normal path: the Tailscale HTTPS MagicDNS URL from the laptop's qr_payload app_url (https://...ts.net), which works away from home on your tailnet; a private Serve URL may use port 8443 so an existing Funnel can keep 443. Loopback http://127.0.0.1:4319 is local dev only, matching the desktop CSP and HTTP capability.</p>
			</div>
			<div class="grid gap-2">
				<Label for="pair-payload">qr_payload from the laptop (optional if session id and secret are filled)</Label>
				<textarea
					id="pair-payload"
					bind:value={payloadText}
					rows="3"
					class="flex w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground"
					placeholder={'{"session_id":"...","secret":"...","app_url":"https://<node>.<tailnet>.ts.net"}'}
				></textarea>
			</div>
			<div class="grid gap-3 sm:grid-cols-2">
				<div class="grid gap-2">
					<Label for="pair-session">Session id</Label>
					<Input id="pair-session" bind:value={sessionId} />
				</div>
				<div class="grid gap-2">
					<Label for="pair-secret">Secret</Label>
					<Input id="pair-secret" bind:value={secret} type="password" />
				</div>
			</div>
			<Button onclick={() => void startPairing()} disabled={stage === 'starting'}>
				<Link class="size-4" aria-hidden="true" />
				{stage === 'starting' ? 'Starting…' : 'Start pairing'}
			</Button>

			<Separator />
			<div class="grid gap-3 sm:grid-cols-3">
				<div class="grid gap-2">
					<Label for="pair-code">Six-digit code</Label>
					<Input id="pair-code" bind:value={code} inputmode="numeric" maxlength={8} />
				</div>
				<div class="grid gap-2">
					<Label for="pair-name">Device name</Label>
					<Input id="pair-name" bind:value={name} />
				</div>
				<div class="flex items-end">
					<Button variant="secondary" onclick={() => void submitCode()} disabled={stage === 'submitting' || !sessionId || !secret}>
						{stage === 'submitting' ? 'Submitting…' : 'Submit code'}
					</Button>
				</div>
			</div>
			<div class="flex flex-wrap gap-2">
				<Badge variant={stage === 'enabled' ? 'default' : 'outline'}>stage: {stage}</Badge>
				{#if session.token}<Badge variant="secondary">stored token present</Badge>{/if}
			</div>
		</Card.Content>
	</Card.Root>
</div>
