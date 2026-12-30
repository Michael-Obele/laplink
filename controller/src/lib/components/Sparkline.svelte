<script lang="ts">
	import { formatPercent, formatRate } from '#lib/format.ts';

	type Props = {
		label: string;
		values: number[];
		color?: string;
		kind?: 'percent' | 'rate';
		note?: string;
	};
	let { label, values, color = '#38bdf8', kind = 'percent', note = '' }: Props = $props();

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

<div class="rounded-lg border border-slate-800 bg-slate-950/50 p-2.5">
	<div class="flex items-baseline justify-between gap-2">
		<span class="text-[11px] font-medium text-slate-400">{label}</span>
		<span class="font-mono text-xs tabular-nums text-slate-100">{shown}</span>
	</div>
	{#if points}
		<svg viewBox="0 0 100 30" preserveAspectRatio="none" class="mt-1 h-12 w-full" role="img" aria-label={`${label} history, latest ${shown}`}>
			<polyline points={points} fill="none" stroke={color} stroke-width="0.9" vector-effect="non-scaling-stroke" />
		</svg>
	{:else}
		<p class="mt-2 text-[11px] text-slate-500">{note || 'Waiting for two samples.'}</p>
	{/if}
</div>