<script lang="ts">
	import { tick } from 'svelte';
	import type { Snippet } from 'svelte';
	import { cn } from '#lib/utils.ts';

	// Deliberate divergence from bits-ui/shadcn-svelte: this is a minimal
	// in-tree dialog shell (custom open/onclose props, no portal, no
	// scroll-lock library). It implements the keyboard/accessibility basics
	// the app needs — aria-labelledby wired to the title id, Escape to close,
	// initial focus on the first focusable control, and a Tab focus trap —
	// without claiming full bits-ui Dialog focus-scope semantics.
	type Props = { open?: boolean; onclose?: () => void; class?: string; children?: Snippet };
	let { open = false, onclose, class: className = '', children }: Props = $props();

	let panel = $state<HTMLDivElement | null>(null);

	const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

	function focusables(): HTMLElement[] {
		if (!panel) return [];
		return [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === panel);
	}

	$effect(() => {
		if (!open) return;
		void tick().then(() => {
			const list = focusables();
			(list[0] ?? panel)?.focus();
		});
	});

	function onKeydown(event: KeyboardEvent): void {
		if (!open) return;
		if (event.key === 'Escape') {
			onclose?.();
			return;
		}
		if (event.key !== 'Tab') return;
		const list = focusables();
		if (list.length === 0) return;
		const first = list[0];
		const last = list[list.length - 1];
		const active = document.activeElement;
		if (event.shiftKey && (active === first || active === panel)) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && active === last) {
			event.preventDefault();
			first.focus();
		}
	}
</script>

<svelte:window onkeydown={onKeydown} />

{#if open}
	<div class="fixed inset-0 z-50 flex items-center justify-center p-4">
		<button type="button" class="absolute inset-0 cursor-default bg-black/75" aria-label="Close dialog" onclick={() => onclose?.()}></button>
		<div
			bind:this={panel}
			role="dialog"
			aria-modal="true"
			aria-labelledby="laplink-dialog-title"
			tabindex="-1"
			class={cn('relative z-10 w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 p-4 shadow-2xl', className)}
		>
			{@render children?.()}
		</div>
	</div>
{/if}