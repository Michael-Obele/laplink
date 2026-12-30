<script lang="ts">
	import '../app.css';
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { session, hydrateSession } from '#lib/session.svelte.ts';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import type { Snippet } from 'svelte';

	let { children }: { children?: Snippet } = $props();

	const links = [
		{ href: '/', label: 'Dashboard' },
		{ href: '/terminal', label: 'Terminal' },
		{ href: '/files', label: 'Files' },
		{ href: '/power', label: 'Power' },
		{ href: '/speedtest', label: 'Speed test' },
		{ href: '/devices', label: 'Devices' },
		{ href: '/settings', label: 'Settings' },
		{ href: '/pair', label: 'Pair' }
	];

	onMount(() => {
		void hydrateSession();
		if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => {});
	});
</script>

<div class="min-h-screen bg-[#0b0f14] text-slate-100">
	<header class="border-b border-slate-800 bg-slate-950/80">
		<div class="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-3 py-2.5">
			<div class="flex items-center gap-2.5">
				<span class="rounded bg-sky-600 px-1.5 py-0.5 font-mono text-[11px] font-bold tracking-widest text-white">LL</span>
				<div>
					<p class="text-sm font-semibold leading-none tracking-tight">Laplink</p>
					<p class="mt-0.5 font-mono text-[10px] leading-none text-slate-500">{session.base || 'same origin'}</p>
				</div>
			</div>
			<div class="flex items-center gap-2">
				{#if session.token}
					<Badge variant={session.connection === 'live' ? 'default' : session.connection === 'offline' ? 'destructive' : 'secondary'}>
						{session.connection}
					</Badge>
				{:else}
					<Badge variant="outline">unpaired</Badge>
				{/if}
			</div>
		</div>
		<nav aria-label="Primary" class="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-3 pb-2">
			{#each links as link (link.href)}
				<a
					href={link.href}
					aria-current={page.url.pathname === link.href ? 'page' : undefined}
					class="whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors aria-[current=page]:bg-sky-600 aria-[current=page]:text-white text-slate-400 hover:bg-slate-800 hover:text-slate-100"
				>{link.label}</a>
			{/each}
		</nav>
	</header>

	<main class="mx-auto max-w-6xl px-3 py-4">
		<Card.Root class="mb-3 border-amber-900/60 bg-amber-950/20">
			<Card.Content class="py-2 text-[11px] leading-relaxed text-amber-200/90">
				Passwords belong only at a sudo prompt. This app never asks for your password.
			</Card.Content>
		</Card.Root>
		{@render children?.()}
	</main>
</div>