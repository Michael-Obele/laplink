<script lang="ts">
	let {
		values,
		token = 'var(--chart-1)',
		label,
		class: className = ''
	}: { values: number[]; token?: string; label: string; class?: string } = $props();

	const width = 240;
	const height = 44;
	const points = $derived.by(() => {
		const data = values.slice(-60);
		if (data.length < 2) return '';
		const max = Math.max(...data, 1);
		return data
			.map((v, i) => {
				const x = (i / (data.length - 1)) * width;
				const y = height - (Math.max(0, v) / max) * (height - 6) - 3;
				return `${x.toFixed(1)},${y.toFixed(1)}`;
			})
			.join(' ');
	});
</script>

<svg
	viewBox="0 0 {width} {height}"
	preserveAspectRatio="none"
	role="img"
	aria-label={label}
	class="h-11 w-full {className}"
>
	{#if points}
		<polyline fill="none" stroke={token} stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points={points} />
	{:else}
		<line x1="0" y1={height / 2} x2={width} y2={height / 2} stroke="var(--border)" stroke-width="1" stroke-dasharray="4 4" />
	{/if}
</svg>
