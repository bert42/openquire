<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import { afterNavigate, beforeNavigate, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { GUIDE_STEPS } from '#lib/client/guide';

	/**
	 * The ring and hint of "Show me": after a page opens with `?guide=<step>`, the element marked `data-guide` with that
	 * step is scrolled into view (centred, or from its top when it is taller than the window), ringed (an outline in the brand colour, pulsing unless the user prefers reduced motion)
	 * and a one-line hint shows beside it. It ends on the first click or key press inside the element, on Escape, and on
	 * leaving the page; the `guide` parameter then leaves the address. With no such element nothing happens. Mounted
	 * once in the Shell; it adds nothing that covers the element.
	 */
	let hint = $state<{ text: string; top: number; left: number; pinned: boolean } | null>(null);
	let box = $state<HTMLElement | null>(null);
	let target: HTMLElement | null = null;
	let stop: (() => void) | null = null;
	/** Counts the starts, so one that a later start has replaced stops after its next await. */
	let run = 0;

	/**
	 * Puts the hint by the element: under it when it fits in view, else over it, else pinned to the corner of the window
	 * (an element taller than the window).
	 */
	function place(): void {
		if (!target || !hint) return;
		const r = target.getBoundingClientRect();
		const h = box?.offsetHeight ?? 40;
		const left = Math.max(8, Math.min(r.left, window.innerWidth - 328));
		if (r.bottom + 8 + h <= window.innerHeight) hint = { ...hint, top: r.bottom + 8, left, pinned: false };
		else if (r.top - 8 - h >= 56) hint = { ...hint, top: r.top - 8 - h, left, pinned: false };
		else hint = { ...hint, top: 0, left: 16, pinned: true };
	}

	/**
	 * Ends the ring and hint.
	 * @param clean true to also take `guide` out of the address (the user acted); false when the page is being left
	 */
	function end(clean: boolean): void {
		stop?.();
		stop = null;
		target?.removeAttribute('data-guide-active');
		target = null;
		hint = null;
		if (clean && page.url.searchParams.has('guide')) {
			const url = new URL(page.url.href);
			url.searchParams.delete('guide');
			replaceState(url.pathname + url.search + url.hash, page.state);
		}
	}

	/** Looks for the element named by `?guide=` on the page that has just opened and rings it. */
	async function start(): Promise<void> {
		end(false);
		const mine = ++run;
		const key = page.url.searchParams.get('guide');
		const step = GUIDE_STEPS.find((s) => s.key === key);
		if (!step) return;
		await tick();
		if (mine !== run) return;
		// edit and save share the draft block, so a marker holds one or more keys
		const el = document.querySelector<HTMLElement>(`[data-guide~="${step.key}"]`);
		if (!el) return;
		const details = el.closest('details');
		if (details) details.open = true;
		target = el;
		el.setAttribute('data-guide-active', '');
		hint = { text: step.hint, top: 0, left: 0, pinned: false };
		const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
		// An element taller than the window (the starter characters) is shown from its top, with room for the hint over it:
		// centred, the page would open in its middle with the hint pinned over its content.
		const tall = el.offsetHeight > window.innerHeight - 160;
		el.scrollIntoView({ block: tall ? 'start' : 'center', behavior: reduced ? 'auto' : 'smooth' });
		await tick();
		if (mine !== run) return;
		place();
		/** A click or key press inside the element, or Escape anywhere. */
		const onAct = (e: Event): void => {
			if (e.type === 'keydown' && (e as KeyboardEvent).key === 'Escape') end(true);
			else if (e.target instanceof Node && el.contains(e.target)) end(true);
		};
		window.addEventListener('scroll', place, true);
		window.addEventListener('resize', place);
		document.addEventListener('click', onAct, true);
		document.addEventListener('keydown', onAct, true);
		stop = () => {
			window.removeEventListener('scroll', place, true);
			window.removeEventListener('resize', place);
			document.removeEventListener('click', onAct, true);
			document.removeEventListener('keydown', onAct, true);
		};
	}

	afterNavigate(() => void start());
	beforeNavigate(() => {
		run++;
		end(false);
	});
	onDestroy(() => {
		run++;
		end(false);
	});
</script>

{#if hint}
	<div bind:this={box} id="guide-hint" role="status" class="guide-hint" class:pinned={hint.pinned} style:top={hint.pinned ? undefined : `${hint.top}px`} style:left="{hint.left}px">
		{hint.text}
	</div>
{/if}

<style>
	.guide-hint {
		position: fixed;
		z-index: 40;
		max-width: 20rem;
		padding: 0.45rem 0.7rem;
		border: 1px solid var(--brand);
		border-radius: var(--radius);
		background: var(--card);
		color: var(--foreground);
		font-size: 0.875rem;
		box-shadow: 0 2px 8px rgb(0 0 0 / 0.15);
		pointer-events: none;
	}
	.guide-hint.pinned {
		bottom: 1rem;
	}
	/* The scroll margin leaves room for the top bar and the hint over an element that is shown from its top. */
	:global([data-guide-active]) {
		outline: 3px solid var(--brand);
		outline-offset: 3px;
		scroll-margin-top: 8.5rem;
	}
	@media (prefers-reduced-motion: no-preference) {
		:global([data-guide-active]) {
			animation: guide-pulse 1.6s ease-in-out infinite;
		}
	}
	@keyframes guide-pulse {
		0%,
		100% {
			outline-offset: 3px;
		}
		50% {
			outline-offset: 6px;
		}
	}
</style>
