<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { Button, Card, Checkbox, Dialog, Progress, Select, SelectOption, Snackbar, TextField } from 'material/svelte';
	import Notice from '#lib/components/Notice.svelte';
	import { apiUrl, apiRequest, errorMessage } from '#lib/api.ts';
	import { formatBytes, formatClock } from '#lib/format.ts';
	import { loadRoots } from '#lib/roots.ts';
	import { hydrateSession, session } from '#lib/session.svelte.ts';
	import { loadTransfers, saveTransfer, type TransferRecord } from '#lib/db.ts';
	import { Sha256 } from '#lib/sha256.ts';
	import { icons } from '#lib/nav.ts';
	import type { FileEntry, FileList, UploadState } from '#lib/types.ts';

	const CHUNK = 4 * 1024 * 1024;
	type Preview = { name: string; kind: 'text' | 'image' | 'refuse'; content?: string; url?: string; reason?: string };

	let roots = $state(loadRoots());
	let rootId = $state('');
	let dir = $state('');
	let cursor = $state<string | null>(null);
	let entries = $state<FileEntry[]>([]);
	let total = $state(0);
	let errorText = $state('');
	let notice = $state('');
	let noticeOpen = $state(false);
	let browsing = $state(true);
	let busy = $state(false);
	let overwrite = $state(false);
	let transfers = $state<TransferRecord[]>([]);
	let preview = $state<Preview | null>(null);
	let picker: HTMLInputElement | null = null;
	let mkdirOpen = $state(false);
	let mkdirName = $state('');
	let renameTarget = $state<FileEntry | null>(null);
	let renameName = $state('');
	let mkdirError = $state('');
	let renameError = $state('');

	interface OpfsFile {
		getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
		createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void> }>;
	}
	interface OpfsDir {
		getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDir>;
		getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFile>;
	}
	const opfs = navigator.storage as unknown as {
		getDirectory?: () => Promise<OpfsDir>;
		estimate?: () => Promise<{ quota?: number; usage?: number }>;
	};

	onMount(() => {
		void hydrateSession().then(() => {
			roots = loadRoots();
			rootId = roots[0]?.id ?? '';
			void browse();
			void refreshTransfers();
		});
		return () => { if (preview?.url) URL.revokeObjectURL(preview.url); };
	});

	const writable = $derived(roots.find((root) => root.id === rootId)?.writable ?? false);
	const path = $derived(dir);
	const folders = $derived(entries.filter((entry) => entry.type === 'dir'));
	const files = $derived(entries.filter((entry) => entry.type !== 'dir'));

	function tell(message: string): void {
		notice = message;
		noticeOpen = true;
	}

	function wirePath(name: string): string {
		return dir ? `${dir}/${name}` : name;
	}
	function parentPath(): string {
		const parts = dir.split('/').filter(Boolean);
		parts.pop();
		return parts.join('/');
	}

	async function browse(nextCursor: string | null = null): Promise<void> {
		if (!rootId) { browsing = false; errorText = 'Add a root id in Settings first.'; return; }
		browsing = true;
		errorText = '';
		const query = new URLSearchParams({ root_id: rootId, limit: '100' });
		if (dir) query.set('path', dir);
		if (nextCursor) query.set('cursor', nextCursor);
		const result = await apiRequest<FileList>(`/files?${query}`, { token: session.token });
		browsing = false;
		if (!result.ok) { errorText = errorMessage(result.code, result.message); entries = []; return; }
		entries = nextCursor ? [...entries, ...(result.data?.entries ?? [])] : result.data?.entries ?? [];
		total = result.data?.total_count ?? 0;
		cursor = result.data?.next_cursor ?? null;
	}
	function chooseRoot(next: string): void {
		rootId = next; dir = ''; cursor = null; void browse();
	}

	async function quotaCheck(size: number): Promise<string | null> {
		if (!opfs.getDirectory || !opfs.estimate) return 'OPFS is not available in this browser.';
		const estimate = await opfs.estimate();
		const quota = estimate.quota ?? 0;
		const usage = estimate.usage ?? 0;
		if (quota > 0 && usage + size > quota) return `local_storage_full: file is ${formatBytes(size)}, available OPFS quota is ${formatBytes(Math.max(0, quota - usage))}`;
		return null;
	}
	async function stageDirectory(id: string): Promise<OpfsDir> {
		const base = await opfs.getDirectory!();
		const uploads = await base.getDirectoryHandle('laplink-uploads', { create: true });
		return uploads.getDirectoryHandle(id, { create: true });
	}
	async function stageChunk(id: string, index: number, bytes: Uint8Array): Promise<void> {
		const folder = await stageDirectory(id);
		const handle = await folder.getFileHandle(String(index), { create: true });
		const writer = await handle.createWritable();
		await writer.write(bytes);
		await writer.close();
	}
	async function readChunk(id: string, index: number): Promise<Uint8Array | null> {
		try {
			const folder = await stageDirectory(id);
			const handle = await folder.getFileHandle(String(index));
			const file = await handle.getFile();
			return new Uint8Array(await file.arrayBuffer());
		} catch { return null; }
	}
	// Incremental SHA-256 over the OPFS-staged chunks: read one 4 MiB chunk at
	// a time and feed the hasher, so peak memory stays at chunk size rather
	// than file size (the old digest() buffered the whole file). Files beyond
	// roughly 64 MiB can still exceed a phone browser's OPFS quota; the quota
	// pre-check above refuses those with a named error before staging starts.
	async function digestStaged(stageId: string, chunks: number): Promise<string> {
		const hasher = new Sha256();
		for (let index = 0; index < chunks; index++) {
			const bytes = await readChunk(stageId, index);
			if (!bytes) throw new Error('Staged chunk ' + index + ' is missing; cannot hash the upload.');
			hasher.update(bytes);
		}
		return hasher.digestHex();
	}

	async function putChunk(id: string, index: number, bytes: Uint8Array): Promise<string | null> {
		const response = await fetch(apiUrl(`/files/uploads/${id}/chunks/${index}`), {
			method: 'PUT',
			headers: { authorization: `Bearer ${session.token ?? ''}`, 'content-type': 'application/octet-stream' },
			body: new Blob([bytes as unknown as BlobPart], { type: 'application/octet-stream' })
		});
		if (response.ok) return null;
		const body = await response.json().catch(() => ({})) as { error?: string; message?: string };
		return errorMessage(body.error ?? null, body.message ?? null);
	}

	async function upload(file: File): Promise<void> {
		if (!writable) { errorText = 'This root is read-only. Upload refused.'; return; }
		errorText = '';
		const quotaError = await quotaCheck(file.size);
		if (quotaError) { errorText = quotaError; return; }
		busy = true;
		tell(`Staging ${file.name} in OPFS.`);
		try {
			const stageId = crypto.randomUUID();
			const chunks = Math.ceil(file.size / CHUNK);
			for (let index = 0; index < chunks; index++) {
				const slice = file.slice(index * CHUNK, Math.min(file.size, (index + 1) * CHUNK));
				await stageChunk(stageId, index, new Uint8Array(await slice.arrayBuffer()));
			}
			tell(`Computing SHA-256 for ${file.name}.`);
			const hash = await digestStaged(stageId, chunks);
			const opened = await apiRequest<{ id: string; chunk_size: number }>('/files/uploads', {
				method: 'POST', token: session.token,
				body: { root_id: rootId, path: wirePath(file.name), total_bytes: file.size, sha256: hash, overwrite }
			});
			if (!opened.ok || !opened.data) { errorText = errorMessage(opened.code, opened.message); return; }
			const id = opened.data.id;
			const state = await apiRequest<UploadState>(`/files/uploads/${id}`, { token: session.token });
			const received = state.data?.received_ranges ?? [];
			const transfer: TransferRecord = {
				id, stage_id: stageId, root_id: rootId, path: wirePath(file.name), name: file.name,
				total_bytes: file.size, chunk_size: CHUNK, chunks, status: 'uploading', created_at: Date.now()
			};
			await saveTransfer(transfer);
			transfers = await loadTransfers();
			for (let index = 0; index < chunks; index++) {
				if (received.includes(index)) continue;
				const bytes = await readChunk(stageId, index);
				if (!bytes) { errorText = `Staged chunk ${index} is missing. Re-select the file to start again.`; return; }
				tell(`Sending chunk ${index + 1} of ${chunks} for ${file.name}.`);
				const failure = await putChunk(id, index, bytes);
				if (failure) { errorText = failure; return; }
			}
			const done = await apiRequest<{ committed?: boolean }>(`/files/uploads/${id}/complete`, { method: 'POST', token: session.token });
			if (!done.ok) { errorText = errorMessage(done.code, done.message); return; }
			transfer.status = 'done';
			await saveTransfer(transfer);
			transfers = await loadTransfers();
			tell(`${file.name} uploaded.`);
			await browse();
		} catch (err) {
			errorText = err instanceof Error ? err.message : 'Upload failed.';
		} finally {
			busy = false;
		}
	}
	function chooseFile(event: Event): void {
		const target = event.currentTarget as HTMLInputElement;
		const file = target.files?.[0];
		if (file) void upload(file);
		target.value = '';
	}

	async function resume(transfer: TransferRecord): Promise<void> {
		if (!writable) { errorText = 'This root is read-only. Resume refused.'; return; }
		busy = true;
		errorText = '';
		const state = await apiRequest<UploadState>(`/files/uploads/${transfer.id}`, { token: session.token });
		if (!state.ok || !state.data) {
			errorText = errorMessage(state.code, state.message);
			transfer.status = 'failed'; await saveTransfer(transfer); transfers = await loadTransfers(); busy = false; return;
		}
		const received = state.data.received_ranges;
		for (let index = 0; index < transfer.chunks; index++) {
			if (received.includes(index)) continue;
			const bytes = await readChunk(transfer.stage_id, index);
			if (!bytes) { errorText = `Staged chunk ${index} is missing in this browser.`; busy = false; return; }
			tell(`Resuming chunk ${index + 1} of ${transfer.chunks}.`);
			const failure = await putChunk(transfer.id, index, bytes);
			if (failure) { errorText = failure; busy = false; return; }
		}
		const done = await apiRequest(`/files/uploads/${transfer.id}/complete`, { method: 'POST', token: session.token });
		if (!done.ok) { errorText = errorMessage(done.code, done.message); busy = false; return; }
		transfer.status = 'done'; await saveTransfer(transfer);
		transfers = await loadTransfers();
		tell(`${transfer.name} resumed and committed.`);
		busy = false;
		await browse();
	}
	async function refreshTransfers(): Promise<void> { transfers = await loadTransfers(); }

	async function download(entry: FileEntry): Promise<void> {
		const query = new URLSearchParams({ root_id: rootId, path: wirePath(entry.name) });
		const response = await fetch(apiUrl(`/files/download?${query}`), { headers: { authorization: `Bearer ${session.token ?? ''}` } });
		if (!response.ok) { errorText = `Download failed: ${response.status}`; return; }
		const url = URL.createObjectURL(await response.blob());
		const anchor = document.createElement('a');
		anchor.href = url; anchor.download = entry.name; anchor.click();
		setTimeout(() => URL.revokeObjectURL(url), 5000);
		tell('Downloaded from the laptop. No download bytes are staged locally.');
	}

	async function openPreview(entry: FileEntry): Promise<void> {
		if (preview?.url) URL.revokeObjectURL(preview.url);
		const ext = entry.name.split('.').pop()?.toLowerCase() ?? '';
		if (['svg', 'html', 'htm'].includes(ext)) {
			preview = { name: entry.name, kind: 'refuse', reason: 'SVG and HTML are never previewed inline. Download the file instead.' };
			return;
		}
		const query = new URLSearchParams({ root_id: rootId, path: wirePath(entry.name) });
		if (['jpg', 'jpeg', 'png', 'webp'].includes(ext)) {
			const response = await fetch(apiUrl(`/files/thumbnail?${query}`), { headers: { authorization: `Bearer ${session.token ?? ''}` } });
			if (!response.ok) {
				const body = await response.json().catch(() => ({})) as { error?: string; message?: string };
				preview = { name: entry.name, kind: 'refuse', reason: errorMessage(body.error ?? null, body.message ?? 'Thumbnail refused.') };
				return;
			}
			preview = { name: entry.name, kind: 'image', url: URL.createObjectURL(await response.blob()) };
			return;
		}
		const response = await fetch(apiUrl(`/files/preview?${query}`), { headers: { authorization: `Bearer ${session.token ?? ''}` } });
		if (!response.ok) { errorText = `Preview refused: ${response.status}`; return; }
		preview = { name: entry.name, kind: 'text', content: (await response.text()).slice(0, 4096) };
	}

	const TRASH_KEY = 'laplink_last_trash';
	let lastTrash = $state<{ id: string; root_id: string; name: string } | null>(null);
	onMount(() => {
		try { lastTrash = JSON.parse(localStorage.getItem(TRASH_KEY) ?? 'null'); } catch { lastTrash = null; }
	});
	async function trash(entry: FileEntry): Promise<void> {
		const result = await apiRequest<{ id: string }>('/files/trash', { method: 'POST', token: session.token, body: { root_id: rootId, path: wirePath(entry.name) } });
		if (!result.ok || !result.data) { errorText = errorMessage(result.code, result.message); return; }
		lastTrash = { id: result.data.id, root_id: rootId, name: entry.name };
		localStorage.setItem(TRASH_KEY, JSON.stringify(lastTrash));
		tell(`${entry.name} moved to the root trash.`);
		await browse();
	}
	async function restore(): Promise<void> {
		if (!lastTrash) return;
		const result = await apiRequest('/files/restore', { method: 'POST', token: session.token, body: { id: lastTrash.id } });
		if (!result.ok) { errorText = errorMessage(result.code, result.message); return; }
		tell(`${lastTrash.name} restored.`);
		localStorage.removeItem(TRASH_KEY);
		lastTrash = null;
		await browse();
	}

	async function createFolder(): Promise<void> {
		const name = mkdirName.trim();
		if (!writable || !rootId || !name) return;
		busy = true;
		mkdirError = '';
		const result = await apiRequest('/files/mkdir', {
			method: 'POST', token: session.token, body: { root_id: rootId, path: wirePath(name) }
		});
		busy = false;
		if (!result.ok) { mkdirError = errorMessage(result.code, result.message); return; }
		mkdirOpen = false;
		mkdirName = '';
		tell(`Created folder ${name}.`);
		await browse();
	}

	async function renameEntry(): Promise<void> {
		const target = renameTarget;
		const name = renameName.trim();
		if (!writable || !rootId || !target || !name) return;
		busy = true;
		renameError = '';
		const result = await apiRequest('/files/rename', {
			method: 'POST', token: session.token,
			body: { root_id: rootId, from: wirePath(target.name), to: wirePath(name) }
		});
		busy = false;
		if (!result.ok) { renameError = errorMessage(result.code, result.message); return; }
		renameTarget = null;
		renameName = '';
		tell(`Renamed ${target.name} to ${name}.`);
		await browse();
	}
</script>

<div class="space-y-4">
	<Card variant="outlined" headline="Files">
		{#snippet headerAction()}
			<span
				class="rounded-pill px-3 py-1 text-label-medium font-medium"
				class:bg-primary-container={writable}
				class:text-on-primary-container={writable}
				class:bg-surface-container-highest={!writable}
				class:text-on-surface-variant={!writable}
			>{writable ? 'writable root' : 'read-only root'}</span>
		{/snippet}

		<p class="mb-4 text-body-medium text-on-surface-variant">Browse allowlisted roots. Root ids come from the local Settings fields.</p>
		{#if roots.length === 0}
			<Notice tone="warning" message="No root ids configured." />
			<div class="mt-2"><Button size="m" onclick={() => goto('/settings')}>Add root ids in Settings</Button></div>
		{/if}

		<div class="space-y-4">
			<Select bind:value={rootId} variant="outlined" label="Root" supportingText="Roots are local to this browser." onchange={() => chooseRoot(rootId)}>
				{#each roots as root (root.id)}
					<SelectOption value={root.id}>{root.id}{root.writable ? ' (write)' : ' (read)'}</SelectOption>
				{/each}
			</Select>

			<nav aria-label="Folder path" class="flex min-h-12 flex-wrap items-center gap-1 rounded-tile bg-surface-container-low px-3 py-2">
				<button type="button" class="ll-focus min-h-11 rounded-pill px-3 text-body-medium text-primary underline" onclick={() => { dir = ''; void browse(); }}>{rootId || 'root'}</button>
				{#each dir.split('/').filter(Boolean) as part, index (index)}
					<span aria-hidden="true" class="text-on-surface-variant">/</span>
					<button
						type="button"
						class="ll-focus min-h-11 rounded-pill px-3 text-body-medium text-primary underline"
						onclick={() => { dir = dir.split('/').filter(Boolean).slice(0, index + 1).join('/'); void browse(); }}
					>{part}</button>
				{/each}
				<span class="ml-auto ll-tabular text-label-medium text-on-surface-variant">{total} entries</span>
				<Button variant="outlined" size="m" onclick={() => { mkdirOpen = true; mkdirName = ''; mkdirError = ''; }} disabled={busy || !writable || !rootId}>
					New folder
				</Button>
			</nav>

			{#if errorText}<Notice tone="error" message={errorText} />{/if}

			{#if browsing}
				<div class="flex items-center gap-3">
					<Progress variant="circular" indeterminate size={32} ariaLabel="Loading folder" />
					<span class="text-body-large text-on-surface-variant">Loading folder…</span>
				</div>
			{:else}
				{#if dir}
					<div>
						<Button variant="text" size="m" icon={icons.back} onclick={() => { dir = parentPath(); void browse(); }}>.. parent folder</Button>
					</div>
				{/if}

				{#if folders.length > 0}
					<div class="space-y-2">
						{#each folders as entry (entry.name)}
							<Card variant="filled" headline={`${entry.name}/`} subhead={`Folder · ${formatClock(entry.mtime_ms)}`}>
								{#snippet actions()}
									<Button variant="text" size="m" onclick={() => { dir = wirePath(entry.name); cursor = null; void browse(); }}>Open</Button>
									{#if writable}
										<Button variant="text" size="m" onclick={() => { renameTarget = entry; renameName = entry.name; renameError = ''; }}>Rename</Button>
									{/if}
								{/snippet}
							</Card>
						{/each}
					</div>
				{/if}

				{#if files.length > 0}
					<div class="space-y-2">
						{#each files as entry (entry.name)}
							<Card variant="filled" headline={entry.name} subhead={`${formatBytes(entry.size)} · ${formatClock(entry.mtime_ms)}`}>
								{#snippet actions()}
									<Button variant="text" size="m" onclick={() => openPreview(entry)}>Preview</Button>
									<Button variant="outlined" size="m" onclick={() => download(entry)}>Download</Button>
									{#if writable}
										<Button variant="text" size="m" onclick={() => { renameTarget = entry; renameName = entry.name; renameError = ''; }}>Rename</Button>
										<Button variant="text" size="m" onclick={() => trash(entry)}>Trash</Button>
									{/if}
								{/snippet}
							</Card>
						{/each}
					</div>
				{/if}

				{#if entries.length === 0}
					<Notice tone="info" message="No entries in this folder." />
				{/if}
				{#if cursor}
					<Button variant="outlined" size="m" onclick={() => browse(cursor)}>Load next page</Button>
				{/if}
			{/if}
		</div>
	</Card>

	<Card variant="outlined" headline="Upload">
		<p class="mb-4 text-body-medium text-on-surface-variant">4 MiB chunks staged in OPFS, then sent with SHA-256 verification.</p>
		<div class="space-y-2">
			<Checkbox bind:checked={overwrite} label="Overwrite existing file" disabled={!writable || busy} />
			<input bind:this={picker} type="file" class="hidden" onchange={chooseFile} />
			{#if !writable}<Notice tone="warning" message="Read-only root: new folders, uploads, rename and trash are refused." />{/if}
			{#if busy}
				<Progress indeterminate ariaLabel="Upload in progress" />
			{/if}
		</div>
		{#snippet actions()}
			<Button size="m" icon={icons.folderUp} onclick={() => picker?.click()} disabled={busy || !writable || !rootId}>
				{busy ? 'Working...' : 'Choose file'}
			</Button>
		{/snippet}
	</Card>

	<Card variant="outlined" headline="Transfer journal">
		{#snippet headerAction()}
			<Button variant="outlined" size="m" icon={icons.refresh} onclick={refreshTransfers}>Refresh</Button>
		{/snippet}
		{#if lastTrash && writable}
			<div class="mb-2"><Button variant="text" size="m" onclick={restore}>Restore last trashed</Button></div>
		{/if}
		{#if transfers.length > 0}
			<div class="space-y-2">
				{#each transfers as transfer (transfer.id)}
					<Card variant="filled" headline={transfer.name} subhead={formatBytes(transfer.total_bytes)}>
						{#snippet headerAction()}
							<span
								class="rounded-pill px-3 py-1 text-label-medium font-medium"
								class:bg-primary-container={transfer.status === 'done'}
								class:text-on-primary-container={transfer.status === 'done'}
								class:bg-error-container={transfer.status === 'failed'}
								class:text-on-error-container={transfer.status === 'failed'}
								class:bg-secondary-container={transfer.status === 'uploading'}
								class:text-on-secondary-container={transfer.status === 'uploading'}
							>{transfer.status}</span>
						{/snippet}
						{#snippet actions()}
							{#if transfer.status === 'uploading'}
								<Button variant="outlined" size="m" onclick={() => resume(transfer)} disabled={busy}>Resume</Button>
							{/if}
						{/snippet}
					</Card>
				{/each}
			</div>
		{:else}
			<Notice tone="info" message="No transfers in this browser." />
		{/if}
		<p class="mt-4 text-body-medium text-on-surface-variant">
			Downloads are fetched fresh over HTTP with the device token. No download byte staging is claimed.
		</p>
	</Card>

	{#if preview}
		<Card variant="filled" headline={`Preview: ${preview.name}`} subhead={preview.kind === 'text' ? 'First 4096 characters' : preview.kind}>
			{#snippet headerAction()}
				<Button
					variant="text"
					size="m"
					onclick={() => { if (preview?.url) URL.revokeObjectURL(preview.url); preview = null; }}
				>Close</Button>
			{/snippet}
			{#if preview.kind === 'refuse'}
				<Notice tone="warning" message={preview.reason ?? 'Preview refused.'} />
				<div class="mt-2">
					<Button size="m" onclick={() => {
						const entry = entries.find((item) => item.name === preview?.name);
						if (entry) void download(entry);
					}}>Download instead</Button>
				</div>
			{:else if preview.kind === 'image'}
				<img src={preview.url} alt={`Thumbnail of ${preview.name}`} class="mt-2 max-h-72 max-w-full rounded-tile" />
			{:else}
				<pre class="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-body-medium">{preview.content}</pre>
			{/if}
		</Card>
	{/if}
</div>

<Dialog
	open={mkdirOpen}
	onclose={() => { mkdirOpen = false; mkdirName = ''; mkdirError = ''; }}
	headline="New folder"
	subtitle={`Created inside ${rootId || 'root'}${dir ? '/' + dir : ''}.`}
>
	<div class="space-y-2">
		<TextField label="Folder name" bind:value={mkdirName} supportingText="A single folder name inside the current directory." />
		{#if mkdirError}<Notice tone="error" message={mkdirError} />{/if}
	</div>
	{#snippet actions()}
		<Button variant="text" size="m" onclick={() => { mkdirOpen = false; mkdirName = ''; mkdirError = ''; }}>Cancel</Button>
		<Button size="m" loading={busy} disabled={busy || !writable || !mkdirName.trim()} onclick={createFolder}>Create folder</Button>
	{/snippet}
</Dialog>

<Dialog
	open={renameTarget !== null}
	onclose={() => { renameTarget = null; renameName = ''; renameError = ''; }}
	headline="Rename entry"
	subtitle={renameTarget ? `New name for ${renameTarget.name}.` : ''}
>
	<div class="space-y-2">
		<TextField label="New name" bind:value={renameName} supportingText="Use a name that does not already exist here." />
		{#if renameError}<Notice tone="error" message={renameError} />{/if}
	</div>
	{#snippet actions()}
		<Button variant="text" size="m" onclick={() => { renameTarget = null; renameName = ''; renameError = ''; }}>Cancel</Button>
		<Button size="m" loading={busy} disabled={busy || !writable || !renameName.trim()} onclick={renameEntry}>Rename</Button>
	{/snippet}
</Dialog>

<Snackbar open={noticeOpen} onclose={() => (noticeOpen = false)} message={notice} duration="long" dismissible />
