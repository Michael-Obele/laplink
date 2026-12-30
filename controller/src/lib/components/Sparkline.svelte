<script lang="ts">
	import { formatPercent, formatRate } from '#lib/format.ts';

	type Props = {
		label: string;
		values: number[];
		tone?: 'primary' | 'success' | 'tertiary' | 'secondary';
		kind?: 'percent' | 'rate';
		note?: string;
	};
	let { label, values, tone = 'primary', kind = 'percent', note = '' }: Props = $props();

	const stroke = $derived(
		tone === 'success'
			? 'var(--mtrl-sys-color-success)'
			: tone === 'tertiary'
				? 'var(--mtrl-sys-color-tertiary)'
				: tone === 'secondary'
					? 'var(--mtrl-sys-color-secondary)'
					: 'var(--mtrl-sys-color-primary)'
	);

	const points = $derived.by(() => {
		const source = values.slice(-120);
		if (source.length < 2) return '';
		const max = Math.max(...source, 1);
		const min = Math.min(...source, 0);
		const span = Math.max(max - min, 1);
		return source
			.map((value, index) => {
				const x = (index / (source.length - 1)) * 100;
				const y = 30 - ((value - min) / span) * 27 - 1.5;
				return `${x.toFixed(2)},${y.toFixed(2)}`;
			})
			.join(' ');
	});
	const latest = $derived(values.at(-1));
	const shown = $derived(kind === 'rate' ? formatRate(latest) : formatPercent(latest));
</script>

<div class="rounded-tile bg-surface-container-low px-4 py-3">
	<div class="flex items-baseline justify-between gap-2">
		<span class="text-body-medium text-on-surface-variant">{label}</span>
		<span class="ll-tabular font-mono text-label-large text-on-surface">{shown}</span>
	</div>
	{#if points}
		<svg viewBox="0 0 100 30" preserveAspectRatio="none" class="mt-2 h-12 w-full" role="img" aria-label={`${label} history, latest ${shown}`}>
			<polyline points={points} fill="none" stroke={stroke} stroke-width="0.9" vector-effect="non-scaling-stroke" />
		</svg>
	{:else}
		<p class="mt-2 text-body-medium text-on-surface-variant">{note || 'Waiting for two samples.'}</p>
	{/if}
</div>
