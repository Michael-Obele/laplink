<script lang="ts">
	import { onMount } from 'svelte';
	import * as Alert from '$lib/components/ui/alert/index.js';
	import * as Card from '$lib/components/ui/card/index.js';
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import { Skeleton } from '$lib/components/ui/skeleton/index.js';
	import { ScrollArea } from '$lib/components/ui/scroll-area/index.js';
	import { agentFetch, apiRequest, baseUrl, errorMessage, loadRoots, setRoots, token } from '$lib/api.ts';
	import { Sha256 } from '$lib/sha256.ts';
	import { syncSession } from '$lib/session.svelte.ts';
	import { formatBytes, formatClock } from '$lib/format.ts';
	import type { FileEntry, FileList } from '$lib/types.ts';
	import {
		ArrowLeft,
		ArrowRight,
		CircleExclamationPoint,
		Download,
		FolderOpen,
		Plus,
		RefreshCw,
		Trash,
		Upload
	} from '@lucide/svelte';

	const CHUNK = 4 * 1024 * 1024;

	let roots = $state<ReturnType<typeof loadRoots>>([]);
	let rootId = $state('');
	let dir = $state('');
	let entries = $state<FileEntry[]>([]);
	let total = $state(0);
	let loading = $state(true);
	let busy = $state(false);
	let errorText = $state('');
	let notice = $state('');
	let trashIds = $state<string[]>([]);
	let mkdirOpen = $state(false);
	let mkdirName = $state('');
	let renameTarget = $state<string | null>(null);
	let renameName = $state('');
	let picker: HTMLInputElement | null = null;

	function bindPicker(node: HTMLInputElement): () => void {
		picker = node;
		return () => { picker = null; };
	}

	onMount(() => {
		syncSession();
		roots = loadRoots();
		rootId = roots[0]?.id ?? '';
		void browse();
	});

	const writable = $derived(roots.find((r) => r.id === rootId)?.writable ?? false);

	function pathFor(name: string): string {
		return dir ? `${dir}/${name}` : name;
	}

	async function browse(): Promise<void> {
		errorText = '';
		if (!rootId) {
			loading = false;
			errorText = 'Add a root id in Settings to browse files.';
			entries = [];
			return;
		}
		loading = true;
		const query = new URLSearchParams({ root_id: rootId, limit: '200' });
		if (dir) query.set('path', dir);
		const result = await apiRequest<FileList>(`/files?${query}`);
		loading = false;
		if (!result.ok || !result.data) {
			entries = [];
			errorText = errorMessage(result);
			return;
		}
		entries = result.data.entries;
		total = result.data.total_count;
	}

	function openEntry(entry: FileEntry): void {
		if (entry.type === 'dir') {
			dir = pathFor(entry.name);
			void browse();
		} else {
			void download(entry);
		}
	}

	function up(): void {
		const parts = dir.split('/').filter(Boolean);
		parts.pop();
		dir = parts.join('/');
		void browse();
	}

	async function download(entry: FileEntry): Promise<void> {
		busy = true;
		errorText = '';
		try {
			const query = new URLSearchParams({ root_id: rootId, path: pathFor(entry.name) });
			const response = await agentFetch(baseUrl() + `/files/download?${query}`, {
				headers: token() ? { authorization: `Bearer ${token()}` } : {}
			});
			if (!response.ok) {
				const body = await response.json().catch(() => ({})) as { message?: string; error?: string };
				errorText = body.message ?? body.error ?? `Download failed (${response.status})`;
				return;
			}
			const blob = await response.blob();
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = entry.name;
			a.click();
			URL.revokeObjectURL(url);
			notice = `Downloaded ${entry.name} (${formatBytes(entry.size)}).`;
		} catch {
			errorText = 'The laptop could not be reached for download.';
		} finally {
			busy = false;
		}
	}

	async function uploadFile(file: File): Promise<void> {
		if (!rootId) { errorText = 'Add a root id in Settings first.'; return; }
		if (!writable) { errorText = 'This root is read-only. Upload refused.'; return; }
		if (file.size === 0) { errorText = 'Empty files cannot be uploaded by the agent.'; return; }
		busy = true;
		errorText = '';
		notice = `Hashing ${file.name}…`;
		try {
			const chunks = Math.ceil(file.size / CHUNK);
			const hasher = new Sha256();
			for (let i = 0; i < chunks; i++) {
				const bytes = new Uint8Array(await file.slice(i * CHUNK, Math.min((i + 1) * CHUNK, file.size)).arrayBuffer());
				hasher.update(bytes);
			}
			const hash = hasher.digestHex();
			const wirePath = pathFor(file.name);
			const open = await apiRequest<{ id: string; chunk_size: number }>('/files/uploads', {
				method: 'POST',
				body: { root_id: rootId, path: wirePath, total_bytes: file.size, sha256: hash }
			});
			if (!open.ok || !open.data) { errorText = errorMessage(open); notice = ''; return; }
			const id = open.data.id;
			for (let i = 0; i < chunks; i++) {
				notice = `Uploading ${file.name}: chunk ${i + 1} of ${chunks}`;
				const bytes = new Uint8Array(await file.slice(i * CHUNK, Math.min((i + 1) * CHUNK, file.size)).arrayBuffer());
				const chunkResult = await apiRequest(`/files/uploads/${encodeURIComponent(id)}/chunks/${i}`, {
					method: 'PUT',
					rawBody: bytes,
					headers: { 'content-type': 'application/octet-stream' }
				});
				if (!chunkResult.ok) { errorText = errorMessage(chunkResult); notice = ''; return; }
			}
			const done = await apiRequest<{ committed: boolean; sha256: string }>(`/files/uploads/${encodeURIComponent(id)}/complete`, { method: 'POST' });
			if (!done.ok) { errorText = errorMessage(done); notice = ''; return; }
			notice = `Uploaded ${file.name}: SHA-256 ${done.data?.sha256.slice(0, 12)}`;
			await browse();
		} catch {
			errorText = 'Upload failed: could not hash or reach the laptop.';
		} finally {
			busy = false;
			if (picker) picker.value = '';
		}
	}

	async function createFolder(): Promise<void> {
		if (!writable) { errorText = 'This root is read-only. Folder creation refused.'; return; }
		if (!mkdirName.trim()) return;
		busy = true;
		errorText = '';
		const result = await apiRequest('/files/mkdir', { method: 'POST', body: { root_id: rootId, path: pathFor(mkdirName.trim()) } });
		busy = false;
		if (!result.ok) { errorText = errorMessage(result); return; }
		mkdirOpen = false;
		mkdirName = '';
		notice = 'Folder created.';
		await browse();
	}

	async function rename(): Promise<void> {
		if (!writable) { errorText = 'This root is read-only. Rename refused.'; return; }
		if (!renameTarget || !renameName.trim()) return;
		busy = true;
		errorText = '';
		const result = await apiRequest('/files/rename', {
			method: 'POST',
			body: { root_id: rootId, from: pathFor(renameTarget), to: pathFor(renameName.trim()) }
		});
		busy = false;
		if (!result.ok) { errorText = errorMessage(result); return; }
		renameTarget = null;
		renameName = '';
		notice = 'Renamed.';
		await browse();
	}

	async function trash(entry: FileEntry): Promise<void> {
		if (!writable) { errorText = 'This root is read-only. Trash refused.'; return; }
		busy = true;
		errorText = '';
		const result = await apiRequest<{ id: string }>('/files/trash', { method: 'POST', body: { root_id: rootId, path: pathFor(entry.name) } });
		busy = false;
		if (!result.ok) { errorText = errorMessage(result); return; }
		if (result.data?.id) trashIds = [result.data.id, ...trashIds].slice(0, 10);
		notice = `Trashed ${entry.name}. Restore is available below when a trash id is recorded.`;
		await browse();
	}

	async function restore(id: string): Promise<void> {
		if (!writable) { errorText = 'This root is read-only. Restore refused.'; return; }
		busy = true;
		errorText = '';
		const result = await apiRequest('/files/restore', { method: 'POST', body: { id } });
		busy = false;
		if (!result.ok) { errorText = errorMessage(result); return; }
		trashIds = trashIds.filter((t) => t !== id);
		notice = 'Restored to the original path.';
		await browse();
	}

	function changeRoot(next: string): void {
		rootId = next;
		dir = '';
		setRoots(roots);
		void browse();
	}
</script>

<div class="space-y-4">
	<Card.Root>
		<Card.Header>
			<div>
				<Card.Title>Files</Card.Title>
				<Card.Description>Browse allowlisted roots, transfer with SHA-256 integrity, and trash or restore entries.</Card.Description>
			</div>
		</Card.Header>
		<Card.Content class="space-y-3">
			{#if errorText}<Alert.Root variant="destructive"><CircleExclamationPoint class="size-4" /><Alert.Title>File error</Alert.Title><Alert.Description>{errorText}</Alert.Description></Alert.Root>{/if}
			{#if notice}<Alert.Root><Badge variant="default">done</Badge><Alert.Title>Transfer</Alert.Title><Alert.Description>{notice}</Alert.Description></Alert.Root>{/if}

			<div class="flex flex-wrap items-end gap-3">
				<div class="grid min-w-44 gap-2">
					<Label for="file-root">Root id</Label>
					<select
						id="file-root"
						class="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground"
						value={rootId}
						onchange={(e) => changeRoot(e.currentTarget.value)}
					>
						{#each roots as r (r.id)}<option value={r.id}>{r.id}{r.writable ? ' (write)' : ' (read)'}</option>{/each}
					</select>
				</div>
				<Button variant="outline" onclick={up} disabled={!dir || busy}><ArrowLeft class="size-4" aria-hidden="true" /> Up</Button>
				<Button variant="outline" onclick={() => void browse()} disabled={busy}><RefreshCw class="size-4" aria-hidden="true" /> Refresh</Button>
				<Button variant="outline" onclick={() => { mkdirOpen = true; }} disabled={busy || !rootId || !writable}><Plus class="size-4" aria-hidden="true" /> New folder</Button>
				<Button onclick={() => picker?.click()} disabled={busy || !rootId || !writable}><Upload class="size-4" aria-hidden="true" /> Upload</Button>
				<input {@attach bindPicker} type="file" class="sr-only" aria-label="Choose a file to upload" onchange={(e) => { const f = e.currentTarget.files?.[0]; if (f) void uploadFile(f); }} />
			</div>

			<p class="font-mono text-xs text-muted-foreground">/{rootId}/{dir}</p>

			{#if loading}
				<div class="space-y-2">{#each [0, 1, 2, 3] as i (i)}<Skeleton class="h-10 w-full" />{/each}</div>
			{:else if !rootId}
				<div class="rounded-md border border-border bg-card px-4 py-10 text-center">
					<FolderOpen class="mx-auto size-6 text-muted-foreground" aria-hidden="true" />
					<p class="mt-2 text-sm font-medium">No roots configured</p>
					<p class="text-xs text-muted-foreground">Add read or write root ids in Settings to browse files.</p>
				</div>
			{:else if entries.length === 0}
				<div class="rounded-md border border-border bg-card px-4 py-10 text-center">
					<FolderOpen class="mx-auto size-6 text-muted-foreground" aria-hidden="true" />
					<p class="mt-2 text-sm font-medium">Empty folder</p>
					<p class="text-xs text-muted-foreground">{writable ? 'Upload a file or create a folder above.' : 'This root is read-only.'}</p>
				</div>
			{:else}
				<ScrollArea class="h-105">
					<div class="divide-y divide-border rounded-md border border-border">
						{#each entries as entry (`${entry.type}-${entry.name}`)}
							<div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 hover:bg-accent/40">
								<button type="button" class="flex min-w-0 flex-1 items-center gap-2 text-left" onclick={() => openEntry(entry)}>
									{#if entry.type === 'dir'}<FolderOpen class="size-4 shrink-0 text-primary" aria-hidden="true" />{:else}<ArrowRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />{/if}
									<span class="truncate text-sm font-medium">{entry.name}</span>
									{#if entry.type === 'file'}<span class="font-mono text-xs text-muted-foreground">{formatBytes(entry.size)}</span>{/if}
								</button>
								<div class="flex items-center gap-2">
									<span class="font-mono text-xs text-muted-foreground">{formatClock(entry.mtime_ms)}</span>
									<Button size="sm" variant="ghost" disabled={!writable || busy} onclick={() => { renameTarget = entry.name; renameName = entry.name; }}>Rename</Button>
									{#if entry.type === 'file'}
										<Button size="sm" variant="ghost" disabled={busy} onclick={() => void download(entry)} aria-label="Download {entry.name}"><Download class="size-4" /></Button>
									{/if}
									<Button size="sm" variant="ghost" disabled={!writable || busy} onclick={() => void trash(entry)} aria-label="Trash {entry.name}"><Trash class="size-4" /></Button>
								</div>
							</div>
						{/each}
					</div>
				</ScrollArea>
			{/if}
			<div class="flex flex-wrap items-center gap-2">
				<p class="text-xs text-muted-foreground">{total} items in this folder · the agent enforces the root's writable flag.</p>
				{#if rootId}<Badge variant={writable ? 'default' : 'secondary'}>{writable ? 'writable root' : 'read-only root'}</Badge>{/if}
			</div>

			{#if trashIds.length > 0}
				<div class="space-y-2 border-t border-border pt-3">
					<p class="font-mono text-xs uppercase tracking-widest text-muted-foreground">Trash ids from this session</p>
					{#each trashIds as id (id)}
						<div class="flex items-center justify-between gap-2 font-mono text-xs">
							<span class="truncate text-muted-foreground">{id}</span>
							<Button size="sm" variant="outline" disabled={busy || !writable} onclick={() => void restore(id)}>Restore</Button>
						</div>
					{/each}
				</div>
			{/if}
		</Card.Content>
	</Card.Root>
</div>

<Dialog.Root bind:open={mkdirOpen}>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>New folder</Dialog.Title>
			<Dialog.Description>Created inside /{rootId}/{dir}.</Dialog.Description>
		</Dialog.Header>
		<div class="grid gap-2 py-2">
			<Label for="mkdir-name">Folder name</Label>
			<Input id="mkdir-name" bind:value={mkdirName} placeholder="notes" />
		</div>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => { mkdirOpen = false; }}>Cancel</Button>
			<Button disabled={!mkdirName.trim() || busy || !writable} onclick={() => void createFolder()}>Create</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={() => renameTarget !== null, (v) => { if (!v) renameTarget = null; }}>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>Rename entry</Dialog.Title>
			<Dialog.Description>New name for {renameTarget}.</Dialog.Description>
		</Dialog.Header>
		<div class="grid gap-2 py-2">
			<Label for="rename-name">New name</Label>
			<Input id="rename-name" bind:value={renameName} />
		</div>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => { renameTarget = null; }}>Cancel</Button>
			<Button disabled={!renameName.trim() || busy || !writable} onclick={() => void rename()}>Rename</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
