<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cn } from '#lib/utils.ts';
	let { class: className = '', children }: { class?: string; children?: Snippet } = $props();
</script>

<div class={cn('rounded-xl border border-slate-800 bg-slate-900/70 shadow-sm', className)}>{@render children?.()}</div>