<script lang="ts">
	import { onMount } from 'svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { apiUrl, apiRequest, errorMessage } from '#lib/api.ts';
	import { formatBytes, formatClock } from '#lib/format.ts';
	import { loadRoots } from '#lib/roots.ts';
	import { hydrateSession, session } from '#lib/session.svelte.ts';
	import { loadTransfers, saveTransfer, type TransferRecord } from '#lib/db.ts';
	import { Sha256 } from '#lib/sha256.ts';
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
	let busy = $state(false);
	let overwrite = $state(false);
	let transfers = $state<TransferRecord[]>([]);
	let preview = $state<Preview | null>(null);
	let picker: HTMLInputElement | null = null;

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

	function wirePath(name: string): string {
		return dir ? `${dir}/${name}` : name;
	}
	function parentPath(): string {
		const parts = dir.split('/').filter(Boolean);
		parts.pop();
		return parts.join('/');
	}

	async function browse(nextCursor: string | null = null): Promise<void> {
		if (!rootId) { errorText = 'Add a root id in Settings first.'; return; }
		errorText = '';
		const query = new URLSearchParams({ root_id: rootId, limit: '100' });
		if (dir) query.set('path', dir);
		if (nextCursor) query.set('cursor', nextCursor);
		const result = await apiRequest<FileList>(`/files?${query}`, { token: session.token });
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
		notice = `Staging ${file.name} in OPFS.`;
		try {
			const stageId = crypto.randomUUID();
			const chunks = Math.ceil(file.size / CHUNK);
			for (let index = 0; index < chunks; index++) {
				const slice = file.slice(index * CHUNK, Math.min(file.size, (index + 1) * CHUNK));
				await stageChunk(stageId, index, new Uint8Array(await slice.arrayBuffer()));
			}
			notice = `Computing SHA-256 for ${file.name}.`;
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
				notice = `Sending chunk ${index + 1} of ${chunks} for ${file.name}.`;
				const failure = await putChunk(id, index, bytes);
				if (failure) { errorText = failure; return; }
			}
			const done = await apiRequest<{ committed?: boolean }>(`/files/uploads/${id}/complete`, { method: 'POST', token: session.token });
			if (!done.ok) { errorText = errorMessage(done.code, done.message); return; }
			transfer.status = 'done';
			await saveTransfer(transfer);
			transfers = await loadTransfers();
			notice = `${file.name} uploaded.`;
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
			notice = `Resuming chunk ${index + 1} of ${transfer.chunks}.`;
			const failure = await putChunk(transfer.id, index, bytes);
			if (failure) { errorText = failure; busy = false; return; }
		}
		const done = await apiRequest(`/files/uploads/${transfer.id}/complete`, { method: 'POST', token: session.token });
		if (!done.ok) { errorText = errorMessage(done.code, done.message); busy = false; return; }
		transfer.status = 'done'; await saveTransfer(transfer);
		transfers = await loadTransfers();
		notice = `${transfer.name} resumed and committed.`;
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
		notice = 'Downloaded from the laptop. No download bytes are staged locally.';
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
		notice = `${entry.name} moved to the root trash.`;
		await browse();
	}
	async function restore(): Promise<void> {
		if (!lastTrash) return;
		const result = await apiRequest('/files/restore', { method: 'POST', token: session.token, body: { id: lastTrash.id } });
		if (!result.ok) { errorText = errorMessage(result.code, result.message); return; }
		notice = `${lastTrash.name} restored.`;
		localStorage.removeItem(TRASH_KEY);
		lastTrash = null;
		await browse();
	}
</script>

<Card.Root>
	<Card.Header>
		<div><Card.Title>Files</Card.Title><Card.Description>Browse allowlisted roots. Root ids come from the local Settings fields.</Card.Description></div>
		<Badge variant={writable ? 'default' : 'outline'}>{writable ? 'writable root' : 'read-only root'}</Badge>
	</Card.Header>
	<Card.Content class="space-y-3">
		<div class="flex flex-wrap items-center gap-2">
			<label class="text-xs font-medium text-slate-400" for="files-root">Root</label>
			<select id="files-root" bind:value={rootId} onchange={() => chooseRoot(rootId)} class="h-9 rounded-md border border-slate-700 bg-slate-900 px-2 text-sm">
				{#each roots as root (root.id)}<option value={root.id}>{root.id}{root.writable ? ' (write)' : ' (read)'}</option>{/each}
			</select>
			{#if roots.length === 0}<a class="text-xs text-sky-400 underline" href="/settings">Add root ids in Settings</a>{/if}
		</div>

		<div class="flex flex-wrap items-center gap-1 text-xs text-slate-400">
			<button type="button" class="underline" onclick={() => { dir = ''; void browse(); }}>{rootId || 'root'}</button>
			{#each dir.split('/').filter(Boolean) as part, index (index)}
				<span>/</span>
				<button type="button" class="underline" onclick={() => { dir = dir.split('/').filter(Boolean).slice(0, index + 1).join('/'); void browse(); }}>{part}</button>
			{/each}
			<span class="ml-auto font-mono text-[10px] text-slate-500">{total} entries</span>
		</div>

		{#if errorText}<p class="rounded-md border border-red-900 bg-red-950/30 p-2 text-xs text-red-200">{errorText}</p>{/if}
		{#if notice}<p class="rounded-md border border-emerald-900 bg-emerald-950/30 p-2 text-xs text-emerald-200">{notice}</p>{/if}

		<div class="overflow-x-auto rounded-lg border border-slate-800">
			<table class="w-full text-left text-xs">
				<thead class="bg-slate-900 text-[10px] uppercase tracking-wide text-slate-500"><tr><th class="px-3 py-2">Name</th><th class="px-3 py-2">Size</th><th class="px-3 py-2">Modified</th><th class="px-3 py-2 text-right">Actions</th></tr></thead>
				<tbody>
					{#if dir}<tr class="border-t border-slate-800"><td class="px-3 py-1.5" colspan="4"><button type="button" class="text-sky-400 underline" onclick={() => { dir = parentPath(); void browse(); }}>.. parent folder</button></td></tr>{/if}
					{#each entries as entry (entry.name)}
						<tr class="border-t border-slate-800/70 hover:bg-slate-900/60">
							<td class="px-3 py-1.5">
								{#if entry.type === 'dir'}
									<button type="button" class="text-sky-300 underline" onclick={() => { dir = wirePath(entry.name); cursor = null; void browse(); }}>{entry.name}/</button>
								{:else}
									<button type="button" class="text-slate-200 underline decoration-slate-600" onclick={() => openPreview(entry)}>{entry.name}</button>
								{/if}
							</td>
							<td class="px-3 py-1.5 font-mono text-slate-400">{entry.type === 'dir' ? 'folder' : formatBytes(entry.size)}</td>
							<td class="px-3 py-1.5 font-mono text-slate-500">{formatClock(entry.mtime_ms)}</td>
							<td class="px-3 py-1.5">
								<div class="flex flex-wrap justify-end gap-1.5">
									{#if entry.type === 'file'}
										<Button size="sm" variant="ghost" onclick={() => download(entry)}>Download</Button>
										<Button size="sm" variant="ghost" onclick={() => openPreview(entry)}>Preview</Button>
										{#if writable}<Button size="sm" variant="ghost" onclick={() => trash(entry)}>Trash</Button>{/if}
									{/if}
								</div>
							</td>
						</tr>
					{:else}
						<tr><td class="px-3 py-4 text-center text-slate-500" colspan="4">No entries in this folder.</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
		{#if cursor}<Button size="sm" variant="outline" onclick={() => browse(cursor)}>Load next page</Button>{/if}

		<div class="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
			<div class="flex flex-wrap items-center gap-2">
				<div><p class="text-xs font-semibold text-slate-200">Upload</p><p class="text-[11px] text-slate-500">4 MiB chunks staged in OPFS, then sent with SHA-256 verification.</p></div>
				<label class="ml-auto flex items-center gap-1.5 text-[11px] text-slate-400"><input type="checkbox" bind:checked={overwrite} /> Overwrite existing file</label>
				<input bind:this={picker} type="file" class="hidden" onchange={chooseFile} />
				<Button size="sm" onclick={() => picker?.click()} disabled={busy || !writable || !rootId}>{busy ? 'Working...' : 'Choose file'}</Button>
			</div>
			{#if !writable}<p class="mt-1 text-[11px] text-amber-300">Read-only root: uploads and trash are refused.</p>{/if}
		</div>

		<div class="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<p class="text-xs font-semibold text-slate-200">Transfer journal</p>
				<div class="flex gap-2"><Button size="sm" variant="outline" onclick={refreshTransfers}>Refresh</Button>{#if lastTrash && writable}<Button size="sm" variant="outline" onclick={restore}>Restore last trashed</Button>{/if}</div>
			</div>
			{#each transfers as transfer (transfer.id)}
				<div class="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-2 text-[11px]">
					<span class="font-mono text-slate-300">{transfer.name} <span class="text-slate-600">{formatBytes(transfer.total_bytes)}</span></span>
					<span class="flex items-center gap-2"><Badge variant={transfer.status === 'done' ? 'default' : transfer.status === 'failed' ? 'destructive' : 'secondary'}>{transfer.status}</Badge>{#if transfer.status === 'uploading'}<Button size="sm" variant="outline" onclick={() => resume(transfer)} disabled={busy}>Resume</Button>{/if}</span>
				</div>
			{:else}
				<p class="mt-2 text-[11px] text-slate-500">No transfers in this browser.</p>
			{/each}
			<p class="mt-2 text-[10px] text-slate-500">Downloads are fetched fresh over HTTP with the device token. No download byte staging is claimed.</p>
		</div>

		{#if preview}
			<div class="rounded-lg border border-slate-700 bg-slate-950 p-3">
				<div class="flex items-center justify-between gap-2"><p class="text-xs font-semibold text-slate-200">Preview: {preview.name}</p><Button size="sm" variant="ghost" onclick={() => { if (preview?.url) URL.revokeObjectURL(preview.url); preview = null; }}>Close</Button></div>
				{#if preview.kind === 'refuse'}
					<p class="mt-2 text-xs text-amber-300">{preview.reason}</p>
					<div class="mt-2"><Button size="sm" onclick={() => entries.find((entry) => entry.name === preview?.name) && download(entries.find((entry) => entry.name === preview!.name)!)}>Download instead</Button></div>
				{:else if preview.kind === 'image'}
					<img src={preview.url} alt={`Thumbnail of ${preview.name}`} class="mt-2 max-h-72 max-w-full rounded border border-slate-800" />
				{:else}
					<pre class="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-slate-300">{preview.content}</pre>
				{/if}
			</div>
		{/if}
	</Card.Content>
</Card.Root>