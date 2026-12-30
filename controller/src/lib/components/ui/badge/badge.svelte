<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cn } from '#lib/utils.ts';
	type Props = { variant?: 'default' | 'secondary' | 'destructive' | 'outline'; class?: string; children?: Snippet };
	let { variant = 'default', class: className = '', children }: Props = $props();
	const variants = {
		default: 'bg-sky-600 text-white',
		secondary: 'bg-slate-700 text-slate-200',
		destructive: 'bg-red-800 text-red-50',
		outline: 'border border-slate-600 text-slate-300'
	};
</script>

<span class={cn('inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide', variants[variant], className)}>
	{@render children?.()}
</span>