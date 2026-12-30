<script lang="ts">
	import type { Snippet } from 'svelte';
	let { children }: { children?: Snippet } = $props();
</script>

<!-- id matches aria-labelledby on the dialog panel in dialog.svelte. Only
     one dialog is open at a time in this app, so the fixed id cannot clash. -->
<h2 id="laplink-dialog-title" class="text-base font-semibold text-slate-50">{@render children?.()}</h2>