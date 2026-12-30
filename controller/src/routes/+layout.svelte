<script lang="ts">
	import '../app.css';
	import 'material/styles/base-elements';
	import 'material/styles/typography';
	import 'material/elements/preupgrade.css';
	import { onMount, type Snippet } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import Scaffold from 'material/svelte/scaffold';
	import type { MenuElement } from 'material/elements';
	import {
		AppBar,
		IconButton,
		Menu,
		MenuItem,
		NavigationBar,
		NavigationBarItem,
		NavigationRail,
		NavigationRailItem
	} from 'material/svelte';
	import { session, hydrateSession } from '#lib/session.svelte.ts';
	import { loadTheme } from '#lib/theme.svelte.ts';
	import { icons, moreDestinations, primaryDestinations, titleFor } from '#lib/nav.ts';

	let { children }: { children?: Snippet } = $props();

	let menuOpen = $state(false);
	let menuAnchor = $state<HTMLElement | null>(null);
	let menuComponent = $state<{ readonly element: MenuElement | null }>();
	const currentPath = $derived(page.url.pathname);
	const title = $derived(titleFor(currentPath));
	const primaryActive = $derived(primaryDestinations.some((d) => d.href === currentPath));

	// Menu has no `selected` prop on its element, so drive its MD3 selected
	// state (filled active row + check indicator) from the current route.
	function syncMenuSelection(): void {
		const element = menuComponent?.element as MenuElement | null | undefined;
		element?.component?.setSelected(primaryActive ? null : currentPath);
	}
	$effect(syncMenuSelection);

	function navigateTo(path: string): void {
		menuOpen = false;
		if (path !== currentPath) void goto(path);
	}

	// Navigation items render as real <a href> links inside the shadow root.
	// Intercept the composed host click so SvelteKit does a client navigation.
	function preventLinkReload(event: MouseEvent): void {
		if (event.defaultPrevented || event.button !== 0) return;
		if (event.composedPath().some((node) => node instanceof HTMLAnchorElement)) event.preventDefault();
	}

	onMount(() => {
		menuAnchor = document.getElementById('more-destinations');
		loadTheme();
		void hydrateSession();
		if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => {});
	});
</script>

<div class="h-dvh w-full bg-surface text-on-surface">
	<Scaffold layout="single-pane" navigation="auto" safeAreas>
		{#snippet top()}
			<AppBar headline={title} type="small" noScroll>
				{#snippet leading()}
					{#if currentPath !== '/'}
						<IconButton
							icon={icons.back}
							ariaLabel="Back to dashboard"
							size="m"
							width="narrow"
							onclick={() => navigateTo('/')}
						/>
					{:else}
						<IconButton icon={icons.battery} ariaLabel="Laplink dashboard" size="m" width="narrow" />
					{/if}
				{/snippet}
				{#snippet trailing()}
					<span
						class="ll-tabular hidden rounded-pill px-3 py-1 text-label-medium font-medium sm:inline-flex"
						class:bg-primary-container={session.connection === 'live'}
						class:text-on-primary-container={session.connection === 'live'}
						class:bg-tertiary-container={session.connection !== 'live'}
						class:text-on-tertiary-container={session.connection !== 'live'}
					>
						{session.token ? (session.connection === 'idle' ? 'standby' : session.connection) : 'unpaired'}
					</span>
					<IconButton
						id="more-destinations"
						icon={icons.more}
						ariaLabel="More destinations"
						aria-current={!primaryActive ? 'page' : undefined}
						variant={primaryActive ? 'standard' : 'tonal'}
						class={!primaryActive ? 'bg-secondary-container text-on-secondary-container' : undefined}
						size="m"
						width="narrow"
						onclick={() => (menuOpen = !menuOpen)}
					/>
				{/snippet}
			</AppBar>
		{/snippet}

		{#snippet main()}
			<div class="ll-content mx-auto w-full max-w-3xl px-4 pt-4">
				<div
					class="mb-4 flex items-center gap-2 rounded-tile bg-tertiary-container px-4 py-3 text-body-medium text-on-tertiary-container"
					role="note"
				>
					<span aria-hidden="true">{@html icons.info}</span>
					<span>Passwords belong only at a sudo prompt. This app never asks for your password.</span>
				</div>
				{@render children?.()}
			</div>
		{/snippet}

		{#snippet bottom()}
			<NavigationBar
				value={primaryActive ? currentPath : ''}
				ariaLabel="Primary navigation"
				onchange={(event) => navigateTo(event.detail.value)}
				onclick={preventLinkReload}
			>
				{#each primaryDestinations as dest (dest.href)}
					<NavigationBarItem
						value={dest.href}
						href={dest.href}
						icon={dest.icon}
						selectedIcon={dest.selectedIcon}
					>{dest.label}</NavigationBarItem>
				{/each}
			</NavigationBar>
		{/snippet}

		{#snippet leading()}
			<NavigationRail
				value={primaryActive ? currentPath : ''}
				ariaLabel="Primary navigation"
				onchange={(event) => navigateTo(event.detail.value)}
				onclick={preventLinkReload}
			>
				{#each primaryDestinations as dest (dest.href)}
					<NavigationRailItem
						value={dest.href}
						href={dest.href}
						icon={dest.icon}
						selectedIcon={dest.selectedIcon}
					>{dest.label}</NavigationRailItem>
				{/each}
			</NavigationRail>
		{/snippet}
	</Scaffold>
</div>

<Menu
	bind:this={menuComponent}
	bind:anchor={menuAnchor}
	open={menuOpen}
	onopen={() => { menuOpen = true; syncMenuSelection(); }}
	onclose={() => (menuOpen = false)}
	onselect={(event) => navigateTo(event.detail.value)}
	position="bottom-end"
>
	{#each moreDestinations as dest (dest.href)}
		<MenuItem
			value={dest.href}
			icon={dest.icon}
			aria-current={dest.href === currentPath ? 'page' : undefined}
			class={dest.href === currentPath ? 'bg-secondary-container text-on-secondary-container font-bold' : undefined}
		>{dest.label}</MenuItem>
	{/each}
</Menu>
