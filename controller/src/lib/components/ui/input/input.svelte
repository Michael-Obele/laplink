<script lang="ts">
	import { cn } from '#lib/utils.ts';
	type Props = {
		value?: string;
		type?: string;
		placeholder?: string;
		id?: string;
		name?: string;
		disabled?: boolean;
		readonly?: boolean;
		spellcheck?: boolean;
		class?: string;
		ariaLabel?: string;
		oninput?: (event: Event) => void;
		onkeydown?: (event: KeyboardEvent) => void;
	};
	let {
		value = $bindable(''), type = 'text', placeholder = '', id, name, disabled = false,
		readonly = false, spellcheck = false, class: className = '', ariaLabel, oninput, onkeydown
	}: Props = $props();
</script>

<input
	bind:value
	{type} {placeholder} {id} {name} {disabled} {readonly} {spellcheck}
	{oninput} {onkeydown} aria-label={ariaLabel}
	class={cn('h-9 w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus-visible:outline-2 focus-visible:outline-sky-500 disabled:opacity-50', className)}
/>