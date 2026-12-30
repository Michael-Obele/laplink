<script lang="ts">
	import '../app.css';
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import * as Sidebar from '$lib/components/ui/sidebar/index.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Toaster } from '$lib/components/ui/sonner/index.js';
	import { Separator } from '$lib/components/ui/separator/index.js';
	import { session, syncSession } from '$lib/session.svelte.ts';
	import {
		Activity,
		BatteryCharging,
		FolderOpen,
		Gauge,
		Link,
		Monitor,
		Power,
		Settings,
		Terminal
	} from '@lucide/svelte';

	let { children }: { children?: Snippet } = $props();

	const destinations = [
		{ href: '/', label: 'Dashboard', icon: Activity, hint: 'Live machine telemetry' },
		{ href: '/devices', label: 'Devices', icon: Monitor, hint: 'Paired device tokens' },
		{ href: '/pair', label: 'Pair', icon: Link, hint: 'Enroll this desktop' },
		{ href: '/files', label: 'Files', icon: FolderOpen, hint: 'Browse allowlisted roots' },
		{ href: '/power', label: 'Power', icon: Power, hint: 'Sleep, lock, restart' },
		{ href: '/speedtest', label: 'Speed test', icon: Gauge, hint: 'Laptop bandwidth' },
		{ href: '/terminal', label: 'Terminal', icon: Terminal, hint: 'Live shell on laptop' },
		{ href: '/settings', label: 'Settings', icon: Settings, hint: 'Connection and SFTP' }
	] as const;

	const current = $derived(destinations.find((d) => d.href === page.url.pathname) ?? null);
	const statusLabel = $derived(
		!session.token
			? 'unpaired'
			: session.connection === 'live'
				? 'streaming'
				: session.connection === 'connecting'
					? 'connecting'
					: session.connection === 'reconnecting'
						? 'reconnecting'
						: 'offline'
	);
	const statusVariant = $derived(
		session.connection === 'live' ? 'default' : session.connection === 'offline' ? 'destructive' : 'secondary'
	);

	syncSession();

	function onKeydown(event: KeyboardEvent): void {
		if (!event.altKey || event.ctrlKey || event.metaKey) return;
		const index = Number(event.key);
		if (Number.isInteger(index) && index >= 1 && index <= destinations.length) {
			event.preventDefault();
			void goto(destinations[index - 1].href);
		}
	}
</script>

<svelte:window onkeydown={onKeydown} />

<Sidebar.Provider style="--sidebar-width: 15rem;">
	<div class="flex min-h-svh w-full">
		<Sidebar.Root collapsible="icon" class="border-e border-sidebar-border">
			<Sidebar.Header class="gap-0 px-3 py-4">
				<div class="flex items-center gap-2.5 overflow-hidden">
					<span class="flex size-9 shrink-0 items-center justify-center rounded bg-primary text-primary-foreground font-mono text-xs font-bold tracking-widest">LL</span>
					<div class="group-data-[collapsible=icon]:hidden">
						<p class="text-sm font-semibold leading-none tracking-tight">Laplink</p>
						<p class="mt-1 font-mono text-xs leading-none text-muted-foreground">DESKTOP · 0.1</p>
					</div>
				</div>
			</Sidebar.Header>
			<Separator />
			<Sidebar.Content>
				<Sidebar.Group>
					<Sidebar.GroupLabel class="px-3 font-mono text-xs tracking-widest uppercase">Destinations</Sidebar.GroupLabel>
					<Sidebar.GroupContent>
						<Sidebar.Menu>
							{#each destinations as dest (dest.href)}
								<Sidebar.MenuItem>
									<Sidebar.MenuButton
										isActive={current?.href === dest.href}
										tooltipContent={dest.label}
										class={current?.href === dest.href
											? 'h-10 border-s-2 border-primary bg-sidebar-accent font-semibold text-sidebar-accent-foreground'
											: 'h-10 text-sidebar-foreground/80 hover:text-sidebar-accent-foreground'}
									>
										{#snippet child({ props })}
											<a
												{...props}
												href={dest.href}
												aria-current={current?.href === dest.href ? 'page' : undefined}
												title={dest.hint}
											>
												<dest.icon class="size-4 shrink-0" aria-hidden="true" />
												<span class="group-data-[collapsible=icon]:hidden">{dest.label}</span>
											</a>
										{/snippet}
									</Sidebar.MenuButton>
								</Sidebar.MenuItem>
							{/each}
						</Sidebar.Menu>
					</Sidebar.GroupContent>
				</Sidebar.Group>
			</Sidebar.Content>
			<Sidebar.Footer class="p-3">
				<div class="group-data-[collapsible=icon]:hidden space-y-1.5">
					<div class="flex items-center gap-2 font-mono text-xs text-muted-foreground">
						<BatteryCharging class="size-3.5" aria-hidden="true" />
						<span class="truncate">{session.base}</span>
					</div>
					<p class="text-xs text-muted-foreground">Alt+1…8 to switch destination</p>
				</div>
			</Sidebar.Footer>
		</Sidebar.Root>

		<Sidebar.Inset class="min-w-0">
			<header class="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-card/60 px-4">
				<Sidebar.Trigger aria-label="Toggle navigation rail" />
				<div class="min-w-0 flex-1">
					<h1 class="truncate text-base font-semibold tracking-tight">{current?.label ?? 'Not found'}</h1>
				</div>
				<Badge variant={statusVariant} class="font-mono text-xs">
					{statusLabel}
				</Badge>
			</header>
			<div class="flex-1 overflow-y-auto px-5 py-5">
				<div class="mx-auto max-w-6xl">
					{@render children?.()}
				</div>
			</div>
		</Sidebar.Inset>
	</div>
	<Toaster position="bottom-right" richColors />
</Sidebar.Provider>
