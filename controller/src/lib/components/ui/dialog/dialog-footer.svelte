<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cn } from '#lib/utils.ts';
	let { class: className = '', children }: { class?: string; children?: Snippet } = $props();
</script>

<div class={cn('flex flex-col gap-1', className)}>{@render children?.()}</div>