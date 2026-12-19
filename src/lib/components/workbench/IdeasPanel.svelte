<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import { invalidate } from '$app/navigation';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import IdeaDirection from '#lib/components/workbench/IdeaDirection.svelte';
	import { askFailureText } from '#lib/client/ask-failure';
	import { createFollower } from '#lib/client/follower.svelte';
	import { createRefusals, showNotice } from '#lib/client/results.svelte';
	import type { IdeasState } from '#lib/server/data';
	import type { WorkbenchScope } from '#lib/results/scopes';
	import type { GuideGate } from '#lib/client/guide-gate.svelte';

	type Props = {
		storyId: number;
		/** The thread the guide box belongs to. */
		threadId: number;
		ideas: IdeasState;
		/** The guide box's current text, posted with every add and removal. */
		guide: string;
		/** The page's gate for a guide change in flight: an add or a removal takes it, and waits while a Generate or a Use is out. */
		gate: GuideGate;
		/** Makes the guide box read-only and saves it; resolves false when it could not be saved (it is unlocked again). */
		lockGuide: () => Promise<boolean>;
		/** Lets the guide box be typed in again. */
		unlockGuide: () => void;
		/** Called after an add has landed in the guide box. */
		onguide: () => void;
	};

	/**
	 * The Ideas tab's directions: the ask row (lean, how many chapters, Where next?; Stop while an ask runs), then the
	 * directions of the story's "Where next?" asks, newest ask first, each beat one click from the guide. With none, one
	 * line says what the tab is for. Asks, Stop and the failure sentences work as on the Plan page, which keeps the full
	 * handling (endings, Take, a prose reply kept as a draft).
	 */
	let { storyId, threadId, ideas, guide, gate, lockGuide, unlockGuide, onguide }: Props = $props();

	/** A live ask (just started, or found by a reload) is followed to its end; then the workbench is re-read, so the directions or the failure show. */
	const asking = createFollower({
		stored: () => (ideas.ask.generationId === null ? null : { id: ideas.ask.generationId, live: ideas.ask.live }),
		refresh: () => invalidate('openquire:workbench'),
	});
	const live = $derived(asking.live);

	/** How far an ask looks, and what to lean toward; the lean is saved by an ask and comes back with the page. */
	let count = $state(3);
	let lean = $state(untrack(() => ideas.ask.lean));
	let leanOf = untrack(() => `${storyId}:${ideas.ask.lean}`);
	$effect.pre(() => {
		const signature = `${storyId}:${ideas.ask.lean}`;
		untrack(() => {
			if (signature === leanOf) return;
			leanOf = signature;
			lean = ideas.ask.lean;
		});
	});

	/** The refusal of the tab's last action (an ask, Stop, a dismiss, an add or a removal). */
	const refusals = createRefusals<WorkbenchScope>();
	const refusal = $derived(refusals.for('ideas'));
	/** The ask row at the top of the tab, where a refusal shows. */
	let askRow = $state<HTMLDivElement | null>(null);
	// A refusal shows at the top of the tab, which may be scrolled far from the clicked beat: bring it into view.
	$effect(() => {
		if (refusal?.error) untrack(() => askRow?.scrollIntoView({ block: 'nearest' }));
	});

	/** An ask, Stop or a dismiss: its refusal shows in the tab, and the page is re-read. */
	const submit = refusals.submit();

	/** The tab's root, where the beats' controls are looked up to take the focus. */
	let root = $state<HTMLElement | null>(null);

	/** A Generate or a Use in guide / Use as guide is out: the beats' "+", "−" and "+ all" wait for it. */
	const blocked = $derived(gate.holder === 'generate' || gate.holder === 'use');

	/**
	 * The control that takes the focus once a change has landed: the beat's "−" after its add, its "+" after its removal,
	 * the chapter's first "−" after "+ all"; null when it is not on the page.
	 * @param kind an add or a removal
	 * @param formData what the form posted (the direction, the chapter and, for one beat, the beat)
	 */
	function nextControl(kind: 'add' | 'remove', formData: FormData): HTMLElement | null {
		const chapter = `${formData.get('id')}:${formData.get('c')}`;
		const wanted = kind === 'add' ? '.minus' : '.plus';
		if (!formData.has('b')) return root?.querySelector<HTMLElement>(`[data-idea-chapter="${chapter}"] ${wanted}`) ?? null;
		return root?.querySelector<HTMLElement>(`[data-idea-beat="${chapter}:${formData.get('b')}"] ${wanted}`) ?? null;
	}

	/**
	 * The submit function of an add ("+", "+ all") or a removal ("−"), run under the page's guide gate (so a second one,
	 * or one while a Generate or a Use is out, is dropped): the guide box is locked and saves what is typed (a box that
	 * cannot save refuses the change); the guide's text is posted; once the answer is in, the workbench is re-read (a
	 * refusal too), the box is unlocked, the focus goes to the beat's new control when the clicked one had it and, after
	 * an add, the guide's new last line is shown.
	 * @param kind an add or a removal
	 */
	function guideChange(kind: 'add' | 'remove'): SubmitFunction {
		return async ({ formData, cancel, submitter }) => {
			// the clicked control goes away with the re-render: a keyboard user keeps a place to stand
			const hadFocus = submitter instanceof HTMLElement && document.activeElement === submitter;
			let locked = false;
			try {
				locked = await lockGuide();
			} catch {
				// a lock that throws is a lock that failed: the guide is unlocked again below
				unlockGuide();
			}
			if (!locked) {
				cancel();
				refusals.set({ error: 'The guide has text that could not be saved. Fix that first.', scope: 'ideas' });
				return;
			}
			formData.set('guide', guide);
			return async ({ result, update }) => {
				refusals.note(result);
				try {
					await update({ reset: false });
					// a refusal is not re-read by update: re-read, so a direction dismissed elsewhere goes
					if (result.type === 'failure' || result.type === 'error') await invalidate('openquire:workbench');
				} finally {
					unlockGuide();
				}
				if (hadFocus) {
					await tick();
					const next = result.type === 'success' ? nextControl(kind, formData) : null;
					(next ?? (submitter instanceof HTMLElement && submitter.isConnected ? submitter : null))?.focus({ preventScroll: true });
				}
				if (result.type !== 'success') return;
				showNotice(result.data);
				if (kind === 'add') onguide();
			};
		};
	}
	const addChange = guideChange('add');
	const removeChange = guideChange('remove');
	const addEnhance: SubmitFunction = (input) => gate.guard('ideas', addChange)(input);
	const removeEnhance: SubmitFunction = (input) => gate.guard('ideas', removeChange)(input);

	/** The failed ask's sentence, as the Plan page words it. */
	const failureText = $derived(askFailureText(ideas.ask));

	/** Every direction, newest ask first. */
	const directions = $derived(ideas.runs.flatMap((run) => run.directions));
</script>

<section class="ideas" data-ideas bind:this={root}>
	<div class="ask-row" id="ideas-ask" bind:this={askRow}>
		<input class="lean" bind:value={lean} maxlength={500} placeholder="Lean toward…" aria-label="Lean toward" autocomplete="off" disabled={live} />
		<div class="ask-actions">
			<select class="count" bind:value={count} aria-label="How many chapters" disabled={live}>
				{#each [2, 3, 4, 5, 6] as n (n)}<option value={n}>next {n} chapters</option>{/each}
			</select>
			{#if live}
				<form method="POST" action="?/stopAskNext" use:enhance={submit} class="contents">
					<ActionButton label="■ Stop" busyLabel="Stopping…" variant="outline" size="sm" />
				</form>
			{:else}
				<form method="POST" action="?/askNext" use:enhance={submit} class="contents">
					<input type="hidden" name="count" value={count} />
					<input type="hidden" name="lean" value={lean} />
					<ActionButton model label="Where next?" busyLabel="Asking…" variant="outline" size="sm" />
				</form>
			{/if}
		</div>
		{#if live}<p class="status muted" data-ask-status="live" role="status">The writer is thinking about directions…</p>{/if}
		<ErrorSlot error={refusal?.error} link={refusal?.link} />
		{#if asking.error}<p class="ask-error" role="alert">{asking.error}</p>{/if}
		{#if !live && failureText}
			<p class="ask-error" data-ask-failure={ideas.ask.failure} role="alert">{failureText} <a href="/stories/{storyId}/plan">Open the plan</a></p>
		{/if}
	</div>
	{#if directions.length === 0}
		<p class="muted ideas-empty" data-ideas-empty>Ask where the story could go next, then add the beats you like to the guide.</p>
	{:else}
		<div class="directions">
			{#each directions as direction (direction.id)}
				<IdeaDirection {direction} {threadId} add={addEnhance} remove={removeEnhance} dismiss={submit} {blocked} />
			{/each}
		</div>
	{/if}
</section>

<style>
	.ideas {
		display: grid;
		gap: 1rem;
	}
	.ask-row {
		display: grid;
		gap: 0.5rem;
		padding-bottom: 0.9rem;
		border-bottom: 1px solid var(--border);
	}
	.ask-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.lean,
	.count {
		height: 2rem;
		min-width: 0;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--background);
		color: var(--foreground);
		font: inherit;
		font-size: 0.85rem;
	}
	.lean {
		width: 100%;
		padding: 0 0.6rem;
	}
	.count {
		padding: 0 0.4rem;
	}
	.status {
		margin: 0;
		font-size: 0.85rem;
	}
	.ask-error {
		margin: 0;
		color: var(--save-failed);
		font-size: 0.85rem;
	}
	.ask-error a {
		text-decoration: underline;
	}
	.ideas-empty {
		font-size: 0.875rem;
	}
	.directions {
		display: grid;
		gap: 0.9rem;
	}
</style>
