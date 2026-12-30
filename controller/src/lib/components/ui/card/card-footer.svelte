<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cn } from '#lib/utils.ts';
	let { class: className = '', children }: { class?: string; children?: Snippet } = $props();
</script>

<div class={cn('flex items-center gap-2 border-t border-slate-800 px-4 py-2.5', className)}>{@render children?.()}</div>