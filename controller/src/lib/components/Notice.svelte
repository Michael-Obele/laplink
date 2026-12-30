<script lang="ts">
	type Tone = 'error' | 'warning' | 'success' | 'info';
	let {
		tone = 'info',
		message,
		label = ''
	}: { tone?: Tone; message: string; label?: string } = $props();

	const toneClass = $derived(
		tone === 'error'
			? 'bg-error-container text-on-error-container'
			: tone === 'warning'
				? 'bg-tertiary-container text-on-tertiary-container'
				: tone === 'success'
					? 'bg-primary-container text-on-primary-container'
					: 'bg-surface-container-high text-on-surface'
	);
</script>

<div
	class={`flex flex-wrap items-start gap-2 rounded-tile px-4 py-3 text-body-medium ${toneClass}`}
	role={tone === 'error' ? 'alert' : 'status'}
>
	{#if label}<span class="font-semibold">{label}:</span>{/if}
	<span class="min-w-0 flex-1 break-words">{message}</span>
</div>
