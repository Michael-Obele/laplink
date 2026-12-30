<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cn } from '#lib/utils.ts';
	let { class: className = '', children }: { class?: string; children?: Snippet } = $props();
</script>

<h2 class={cn('text-sm font-semibold tracking-tight text-slate-100', className)}>{@render children?.()}</h2>