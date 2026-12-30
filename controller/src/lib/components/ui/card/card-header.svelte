<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cn } from '#lib/utils.ts';
	let { class: className = '', children }: { class?: string; children?: Snippet } = $props();
</script>

<div class={cn('flex flex-wrap items-start justify-between gap-2 px-4 pt-3.5 pb-2', className)}>{@render children?.()}</div>