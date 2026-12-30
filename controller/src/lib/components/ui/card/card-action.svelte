<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cn } from '#lib/utils.ts';
	let { class: className = '', children }: { class?: string; children?: Snippet } = $props();
</script>

<div class={cn('flex items-center gap-1.5', className)}>{@render children?.()}</div>