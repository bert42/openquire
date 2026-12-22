<script lang="ts" module>
	import type { GenerationKind, LiveRun } from '#lib/server/data';

	/** How often the indicator asks while something runs, in milliseconds. */
	export const POLL_MS = 2000;
	/** How long the indicator keeps asking after a model control was pressed, in milliseconds. */
	export const AFTER_CALL_MS = 15_000;

	/** What the indicator says a run of each kind is doing. */
	export const DOING: Record<GenerationKind, string> = {
		draft: 'writing…',
		brainstorm: 'answering…',
		check: 'checking…',
		rewrite: 'rewriting…',
		notes: 'reading for the notes…',
		sheet: 'drafting the character…',
		picture: 'making a picture…',
		plan: 'thinking about directions…',
		scene: 'picturing the story…',
		story_picture: 'making a picture…',
		cast: 'reading for the cast…',
		summary: 'summarising a chapter…',
		map: 'drawing the map…'
	};
</script>

<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { afterNavigate } from '$app/navigation';
	import { modelCalls } from '#lib/client/model-calls.svelte';

	/**
	 * Always-present model activity: a hollow dot and "model idle", or a pulsing brand dot and what runs ("writing…",
	 * with " +n" when more runs), linked to where it shows; "waiting for the model…" while a model control is busy and no
	 * run is listed yet. It asks GET /api/activity on mount and after every navigation, then every POLL_MS while the
	 * last answer listed runs or for AFTER_CALL_MS after a model control was pressed; an idle page asks nothing more.
	 * fixed shows a given state and asks nothing (the feedback kit).
	 */
	let { fixed }: { fixed?: { live: LiveRun[]; waiting?: boolean } } = $props();

	let fetched = $state<LiveRun[]>([]);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let asking = false;
	let gone = false;

	const live = $derived(fixed ? fixed.live : fetched);
	const waiting = $derived(fixed ? (fixed.waiting ?? false) : modelCalls.busy > 0);
	const newest = $derived(live[0]);
	const busy = $derived(newest !== undefined || waiting);
	const text = $derived(newest ? DOING[newest.kind] + (live.length > 1 ? ` +${live.length - 1}` : '') : waiting ? 'waiting for the model…' : 'model idle');

	/** Asks again after POLL_MS when a run was listed last time or a model control was pressed lately; else stops. */
	function schedule(): void {
		clearTimeout(timer);
		timer = undefined;
		if (gone || fixed) return;
		if (fetched.length > 0 || Date.now() < modelCalls.startedAt + AFTER_CALL_MS) timer = setTimeout(refresh, POLL_MS);
	}

	/** Fetches the runs at work now, then schedules the next ask. A failed ask keeps the last answer. */
	async function refresh(): Promise<void> {
		if (asking || gone || fixed) return;
		asking = true;
		clearTimeout(timer);
		timer = undefined;
		try {
			const res = await fetch('/api/activity', { cache: 'no-store' });
			if (res.ok) fetched = (await res.json()) as LiveRun[];
		} catch {
			// offline or the server restarting: try again on the next tick, if there is one
		} finally {
			asking = false;
		}
		schedule();
	}

	afterNavigate(() => void refresh());

	// A model control was pressed: start asking, unless an ask is already on its way.
	$effect(() => {
		void modelCalls.startedAt;
		untrack(() => {
			if (modelCalls.startedAt > 0 && timer === undefined && !asking) schedule();
		});
	});

	onDestroy(() => {
		gone = true;
		clearTimeout(timer);
	});
</script>

<span class="model-activity" role="status" aria-live="polite" data-model-activity data-busy={busy ? '' : undefined}>
	<span class="dot" aria-hidden="true"></span>
	{#if newest}<a href={newest.href}>{text}</a>{:else}<span class="idle-text">{text}</span>{/if}
</span>

<style>
	.model-activity {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		color: var(--muted-foreground);
		font-size: 0.75rem;
		white-space: nowrap;
	}
	.model-activity a {
		color: var(--foreground);
		text-decoration: underline;
		text-decoration-color: var(--border);
		text-underline-offset: 2px;
	}
	.model-activity a:hover {
		text-decoration-color: currentColor;
	}
	.dot {
		width: 0.5rem;
		height: 0.5rem;
		border: 1.5px solid var(--muted-foreground);
		border-radius: 999px;
	}
	[data-busy] .dot {
		border-color: var(--brand);
		background: var(--brand);
		animation: model-pulse 1.4s ease-in-out infinite;
	}
	@keyframes model-pulse {
		50% {
			opacity: 0.3;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		[data-busy] .dot {
			animation: none;
		}
	}
</style>
