<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	let { onclick, children }: { onclick?: (event: MouseEvent) => void; children?: Snippet } = $props();
</script>

<Button variant="outline" size="sm" {onclick}>{@render children?.()}</Button>