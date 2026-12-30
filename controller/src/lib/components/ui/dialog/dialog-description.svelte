<script lang="ts">
	import type { Snippet } from 'svelte';
	let { children }: { children?: Snippet } = $props();
</script>

<p class="text-sm leading-relaxed text-slate-400">{@render children?.()}</p>