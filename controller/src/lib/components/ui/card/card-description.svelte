<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cn } from '#lib/utils.ts';
	let { class: className = '', children }: { class?: string; children?: Snippet } = $props();
</script>

<p class={cn('text-xs text-slate-400', className)}>{@render children?.()}</p>