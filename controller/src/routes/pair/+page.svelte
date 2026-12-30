<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { Button, Card, Dialog, Progress, Snackbar, TextField } from 'material/svelte';
	import jsQR from 'jsqr';
	import Notice from '#lib/components/Notice.svelte';
	import { apiRequest, commitTypedBase, errorMessage, saveBase } from '#lib/api.ts';
	import { clearPaired, hydrateSession, session, setPaired } from '#lib/session.svelte.ts';
	import { icons } from '#lib/nav.ts';

	type Stage = 'idle' | 'starting' | 'started' | 'submitting' | 'pending' | 'enabled' | 'dead';
	type ScanState = 'idle' | 'requesting' | 'scanning' | 'denied' | 'unavailable' | 'invalid';

	const eyeIcon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" style="fill:none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12"/><circle cx="12" cy="12" r="3"/></svg>';
	const eyeOffIcon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" style="fill:none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.6 5.2A10.9 10.9 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2"/><path d="M6.6 6.6C3.7 8.5 2 12 2 12s3.6 7 10 7c1.6 0 3-.4 4.3-1"/><path d="m2 2 20 20"/></svg>';
	const qrIcon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" style="fill:none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3z"/><path d="M20 14v3"/><path d="M14 20h3"/><path d="M20 20h1"/></svg>';

	// Private Tailscale Serve HTTPS URL printed by laplink admin pair start as
	// app_url. The MagicDNS host may include an explicit port (1-65535).
	const APP_URL_RE = /^https:\/\/[a-z0-9.-]+\.ts\.net(?::([1-9]\d{0,4}))?$/;
	const MAX_APP_URL_PORT = 65535;
	const LOOPBACK_BASE_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/;
	const APP_URL_NOTICE =
		'Pairing payload app_url must be an HTTPS Tailscale MagicDNS address ending in .ts.net (optional port 1-65535), with no userinfo, path, query or hash. Your current base URL and session fields were kept.';

	function isAllowedAppUrl(value: string): boolean {
		const match = APP_URL_RE.exec(value);
		if (!match) return false;
		return match[1] === undefined || Number(match[1]) <= MAX_APP_URL_PORT;
	}

	function isReplaceableBase(value: string): boolean {
		return !value || value === 'https://localhost' || LOOPBACK_BASE_RE.test(value);
	}

	let revealSecret = $state(false);
	let revealToken = $state(false);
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
	let scanOpen = $state(false);
	let scanState = $state<ScanState>('idle');
	let scanNotice = $state('');

	let pollTimer: ReturnType<typeof setInterval> | null = null;
	let stopped = false;
	let stream = $state<MediaStream | null>(null);
	let video = $state<HTMLVideoElement | null>(null);
	let scanCanvas: HTMLCanvasElement | null = null;
	let scanFrame = 0;
	let scanStartedAt = 0;

	onMount(() => {
		void hydrateSession().then(() => { baseUrl = session.base; });
		return () => { stopped = true; stopPoll(); };
	});

	onDestroy(() => {
		stopped = true;
		stopPoll();
		stopScan();
	});

	function stopPoll(): void {
		if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
	}

	function stopScan(): void {
		if (scanFrame) { cancelAnimationFrame(scanFrame); scanFrame = 0; }
		if (stream) {
			for (const track of stream.getTracks()) track.stop();
			stream = null;
		}
		if (video) video.srcObject = null;
		scanCanvas = null;
	}

	function closeScan(): void {
		stopScan();
		scanOpen = false;
		scanState = 'idle';
		scanNotice = '';
	}

	async function openScan(): Promise<void> {
		stopScan();
		scanNotice = '';
		scanState = 'requesting';
		scanOpen = true;
		if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
			scanState = 'unavailable';
			scanNotice = 'Camera API is not available here. Use the Android app, or paste the qr_payload line instead.';
			return;
		}
		try {
			stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } });
		} catch (error) {
			stopScan();
			const name = error instanceof DOMException ? error.name : '';
			if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
				scanState = 'denied';
				scanNotice = 'Camera permission denied. Allow camera access for this app, or paste the qr_payload line instead.';
			} else {
				scanState = 'unavailable';
				scanNotice = 'Camera unavailable on this device. Paste the qr_payload line instead.';
			}
			return;
		}
		if (!scanOpen || stopped) { closeScan(); return; }
		scanStartedAt = performance.now();
		scanState = 'scanning';
		scanFrame = requestAnimationFrame(scanTick);
	}

	function scanTick(): void {
		scanFrame = 0;
		if (!scanOpen || !stream || stopped) return;
		if (!video) { scanFrame = requestAnimationFrame(scanTick); return; }
		if (video.srcObject !== stream) {
			video.srcObject = stream;
			void video.play().catch(() => {});
		}
		if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0 && video.videoHeight > 0) {
			const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
			const width = Math.max(1, Math.round(video.videoWidth * scale));
			const height = Math.max(1, Math.round(video.videoHeight * scale));
			if (!scanCanvas) scanCanvas = document.createElement('canvas');
			if (scanCanvas.width !== width || scanCanvas.height !== height) {
				scanCanvas.width = width;
				scanCanvas.height = height;
			}
			const ctx = scanCanvas.getContext('2d', { willReadFrequently: true });
			if (ctx) {
				ctx.drawImage(video, 0, 0, width, height);
				const image = ctx.getImageData(0, 0, width, height);
				const found = jsQR(image.data, width, height);
				if (found?.data) {
					payloadText = found.data;
					if (!parsePayload()) {
						stopScan();
						scanState = 'invalid';
						scanNotice = message || 'QR decoded, but it is not a valid qr_payload. Paste the qr_payload line or try again.';
						return;
					}
					closeScan();
					tell('QR code scanned. Session id, secret and base URL filled.');
					return;
				}
				if (scanState === 'scanning' && performance.now() - scanStartedAt > 4000) {
					scanState = 'invalid';
					scanNotice = 'No readable QR found. Hold the laptop code steady inside the frame, or paste the qr_payload line.';
				}
			}
		}
		scanFrame = requestAnimationFrame(scanTick);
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
			let payloadBase: string | null = null;
			if (parsed.address !== undefined || parsed.port !== undefined) {
				const address = parsed.address;
				if ((address !== '127.0.0.1' && address !== 'localhost') || parsed.port !== 4319) {
					tell('Pairing payload must point at loopback 127.0.0.1 or localhost on port 4319. Your current base URL was kept.');
					return false;
				}
				payloadBase = 'http://' + String(address) + ':4319';
			}
			let appUrl: string | null = null;
			if (parsed.app_url !== undefined) {
				if (typeof parsed.app_url !== 'string' || !isAllowedAppUrl(parsed.app_url)) {
					tell(APP_URL_NOTICE);
					return false;
				}
				appUrl = parsed.app_url;
			}
			const targetBase = appUrl ?? payloadBase;
			if (targetBase) {
				const currentBase = baseUrl.trim().replace(/\/+$/, '');
				// The normal flow uses the Tailscale HTTPS app_url from the payload.
				// Loopback is only for local development; a deliberate custom HTTPS
				// base must win over both.
				if (isReplaceableBase(currentBase)) {
					baseUrl = targetBase;
					session.base = saveBase(targetBase);
				}
			}
			if (typeof parsed.session_id === 'string') sessionId = parsed.session_id;
			if (typeof parsed.secret === 'string') secret = parsed.secret;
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
		<p class="mb-4 text-body-medium text-on-surface-variant">On the laptop run laplink admin pair start, then scan its QR code or paste its qr_payload line here. The payload carries the private Tailscale Serve HTTPS address (which may include an explicit port) so this app works away from home over the internet on the same tailnet. The six-digit code is confirmed at the PC terminal; scopes are granted there only.</p>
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
			<div class="flex flex-col gap-2 sm:flex-row sm:items-start">
				<div class="min-w-0 flex-1">
					<TextField
						type="multiline"
						rows={3}
						label="qr_payload from the laptop"
						bind:value={payloadText}
						supportingText={'Paste the full qr_payload line, e.g. {"session_id":"ses_...","secret":"...","app_url":"https://<node>.<tailnet>.ts.net"}'}
					/>
				</div>
				<Button variant="outlined" size="m" icon={qrIcon} onclick={() => void openScan()} disabled={scanOpen}>Scan QR</Button>
			</div>
			<div class="grid gap-4 sm:grid-cols-2">
				<TextField
					label="Session id"
					bind:value={sessionId}
					error={fieldError && !sessionId}
					supportingText={fieldError && !sessionId ? 'Session id is required to start pairing.' : 'From the laptop qr_payload.'}
				/>
				<TextField
					label="Pairing secret"
					type={revealSecret ? 'text' : 'password'}
					trailingIcon={revealSecret ? eyeOffIcon : eyeIcon}
					trailingIconLabel={revealSecret ? 'Hide pairing secret' : 'Show pairing secret'}
					ontrailing={() => (revealSecret = !revealSecret)}
					bind:value={secret}
					error={fieldError && !secret}
					supportingText={fieldError && !secret ? 'Pairing secret is required to start pairing.' : 'From the laptop output.'}
				/>
				<TextField label="Six-digit code" bind:value={code} supportingText="Shown on the laptop." />
				<TextField label="Device name" bind:value={name} supportingText="How this phone appears in Devices." />
			</div>
			<TextField
				label="Agent base URL"
				bind:value={baseUrl}
				supportingText="Stored in localStorage as laplink_base. The qr_payload app_url fills this with the private Tailscale Serve HTTPS address; loopback is only for local development."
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
					type={revealToken ? 'text' : 'password'}
					trailingIcon={revealToken ? eyeOffIcon : eyeIcon}
					trailingIconLabel={revealToken ? 'Hide device token' : 'Show device token'}
					ontrailing={() => (revealToken = !revealToken)}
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

<Dialog open={scanOpen} onclose={closeScan} headline="Scan pairing QR">
	<div class="space-y-4">
		{#if scanState === 'requesting'}
			<div class="flex items-center gap-3 rounded-tile bg-surface-container-high px-4 py-3">
				<Progress variant="circular" indeterminate size={32} ariaLabel="Requesting camera" />
				<span class="text-body-large text-on-surface-variant">Requesting camera...</span>
			</div>
		{:else if scanState === 'denied' || scanState === 'unavailable' || scanState === 'invalid'}
			<Notice tone={scanState === 'invalid' ? 'warning' : 'error'} message={scanNotice} />
		{/if}

		{#if scanState === 'scanning' || scanState === 'invalid'}
			<div class="relative overflow-hidden rounded-large bg-surface-container-highest">
				<video
					bind:this={video}
					class="block aspect-square w-full object-cover"
					playsinline
					muted
					aria-label="Camera viewfinder for the pairing QR code"
				></video>
				<div class="pointer-events-none absolute inset-0 flex items-end justify-center p-4">
					<span class="rounded-pill bg-surface-container-high px-3 py-1 text-label-medium text-on-surface-variant">
						{scanState === 'invalid' && !stream ? 'QR not decoded' : 'Align the laptop QR code inside the frame'}
					</span>
				</div>
			</div>
		{/if}

		{#if scanState === 'invalid' && !stream}
			<div><Button variant="outlined" size="m" onclick={() => void openScan()}>Try camera again</Button></div>
		{/if}
	</div>
	{#snippet actions()}
		<Button variant="text" size="m" onclick={closeScan}>Close</Button>
	{/snippet}
</Dialog>

<Snackbar open={noticeOpen} onclose={() => (noticeOpen = false)} message={message} duration="long" dismissible />
