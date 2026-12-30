<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cn } from '#lib/utils.ts';

	type Props = {
		variant?: 'default' | 'destructive' | 'outline' | 'secondary' | 'ghost' | 'link';
		size?: 'default' | 'sm' | 'lg' | 'icon';
		class?: string;
		type?: 'button' | 'submit' | 'reset';
		disabled?: boolean;
		href?: string;
		ariaLabel?: string;
		title?: string;
		onclick?: (event: MouseEvent) => void;
		children?: Snippet;
	};

	let {
		variant = 'default', size = 'default', class: className = '', type = 'button',
		disabled = false, href, ariaLabel, title, onclick, children
	}: Props = $props();

	const variants: Record<NonNullable<Props['variant']>, string> = {
		default: 'bg-sky-600 text-white hover:bg-sky-500',
		destructive: 'bg-red-700 text-white hover:bg-red-600',
		outline: 'border border-slate-600 bg-transparent text-slate-100 hover:bg-slate-800',
		secondary: 'bg-slate-700 text-slate-100 hover:bg-slate-600',
		ghost: 'bg-transparent text-slate-300 hover:bg-slate-800',
		link: 'bg-transparent text-sky-400 underline underline-offset-4 hover:text-sky-300'
	};
	const sizes: Record<NonNullable<Props['size']>, string> = {
		default: 'h-9 px-3.5 text-sm',
		sm: 'h-7 px-2.5 text-xs',
		lg: 'h-11 px-5 text-sm',
		icon: 'h-9 w-9 text-sm'
	};
	const classes = $derived(cn(
		'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md font-medium transition-colors disabled:pointer-events-none disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400',
		variants[variant], sizes[size], className
	));
</script>

{#if href}
	<a {href} class={classes} aria-label={ariaLabel} {title} onclick={onclick}>{@render children?.()}</a>
{:else}
	<button {type} {disabled} class={classes} aria-label={ariaLabel} {title} onclick={onclick}>{@render children?.()}</button>
{/if}