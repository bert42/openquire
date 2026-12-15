<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { enhance, type SubmitFunction } from '$app/forms';
	import Shell from '#lib/components/Shell.svelte';
	import * as Card from '#lib/components/ui/card/index';
	import { Button } from '#lib/components/ui/button/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AutosaveField from '#lib/components/AutosaveField.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import MeterBar from '#lib/components/MeterBar.svelte';
	import SentView from '#lib/components/workbench/SentView.svelte';
	import StorySidebar from '#lib/components/stories/StorySidebar.svelte';
	import DirectionCard from '#lib/components/plan/DirectionCard.svelte';
	import PlannedCard from '#lib/components/plan/PlannedCard.svelte';
	import WrittenRow from '#lib/components/plan/WrittenRow.svelte';
	import { createGenerationStream } from '#lib/client/stream.svelte';
	import { toast, type Toast } from '#lib/client/toast';
	import type { PageProps } from './$types';

	/**
	 * The Plan page: the premise, the outline (written chapters, then planned ones), the two asks, and the directions
	 * the writer offered, kept until each is taken or dismissed.
	 */
	let { data }: PageProps = $props();

	const plan = $derived(data.plan);
	const url = $derived(`/api/stories/${plan.story.id}/autosave`);
	let premise = $state(untrack(() => plan.story.premise));
	let premiseOf = untrack(() => plan.story.id);
	$effect.pre(() => {
		const id = plan.story.id;
		untrack(() => {
			if (id === premiseOf) return;
			premiseOf = id;
			premise = plan.story.premise;
		});
	});

	/**
	 * The target of the directions' "+" on beats: the planned card last focused or clicked (or chosen in the select),
	 * as its id, or "new". Client state only. A card that is gone falls back to the last planned card, else "new".
	 */
	let picked = $state<string | null>(null);
	const target = $derived.by(() => {
		if (picked === 'new') return 'new';
		if (picked !== null && plan.planned.some((c) => String(c.id) === picked)) return picked;
		const last = plan.planned.at(-1);
		return last ? String(last.id) : 'new';
	});
	/** The select's entries: each planned card, then a new chapter. */
	const targets = $derived([
		...plan.planned.map((c) => ({ value: String(c.id), text: c.title.trim() === '' ? `Chapter ${c.number}` : `Chapter ${c.number}: ${c.title}` })),
		{ value: 'new', text: 'A new chapter' },
	]);
	const targetText = $derived(targets.find((t) => t.value === target)?.text ?? 'A new chapter');
	/** The planned card components by id, so a card can be made to save before something changes its beats. */
	let cardRefs = $state<Record<number, PlannedCard | undefined>>({});

	const stream = createGenerationStream();
	let followed = $state<number | null>(null);
	let refreshing = $state(false);
	const live = $derived(plan.ask.live || stream.live || refreshing);
	let sentView = $state<SentView | null>(null);

	/** How far an ask looks, and what to lean toward; the lean is saved by an ask and comes back with the page. */
	let count = $state(3);
	let lean = $state(untrack(() => plan.ask.lean));
	let leanOf = untrack(() => `${plan.story.id}:${plan.ask.lean}`);
	$effect.pre(() => {
		const signature = `${plan.story.id}:${plan.ask.lean}`;
		untrack(() => {
			if (signature === leanOf) return;
			leanOf = signature;
			lean = plan.ask.lean;
		});
	});

	type Refusal = { error?: string; link?: { href: string; label: string } };
	/** The refusal of the last ask, and of the last action on the outline or a direction. */
	let askRefusal = $state<Refusal | null>(null);
	let planRefusal = $state<Refusal | null>(null);

	/** Re-reads the page once its ask ends, so the directions or the failure show. */
	async function ended(): Promise<void> {
		refreshing = true;
		try {
			await invalidateAll();
		} finally {
			refreshing = false;
		}
	}

	// A live ask (just started, or found by a reload) is followed to its end.
	$effect(() => {
		const id = plan.ask.live ? plan.ask.generationId : null;
		if (id === null) {
			// nothing runs: forget the last run, since the database may give the next one the same id
			untrack(() => (followed = null));
			return;
		}
		if (followed === id) return;
		untrack(() => {
			followed = id;
			stream.attach(id, () => void ended());
		});
	});

	onDestroy(() => stream.detach());

	/** An ask: its refusal shows under the bar; the typed lean and the count stay. */
	const askEnhance: SubmitFunction = () => async ({ result, update }) => {
		askRefusal = result.type === 'failure' ? ((result.data ?? {}) as Refusal) : null;
		await update({ reset: false });
	};
	/**
	 * Everything else on the page: its refusal shows above the outline, and the page is re-read. Take's notice is shown
	 * here, since the direction's own button is gone once the page has been re-read.
	 */
	const planEnhance: SubmitFunction = ({ action }) => async ({ result, update }) => {
		planRefusal = result.type === 'failure' ? ((result.data ?? {}) as Refusal) : null;
		await update({ reset: false });
		const notice = result.type === 'success' && (action.search.includes('takeDirection') || action.search.includes('addDirectionChapter')) ? (result.data?.toast as Toast | undefined) : undefined;
		if (notice) toast(notice);
	};

	/** Whether an add of a beat is on its way. */
	let adding = false;

	/**
	 * A "+" on a beat: the target card saves what is typed first (a card that cannot save refuses the add, and its
	 * reason shows above the outline), then the beat is posted to the target; the page is re-read and shows the notice.
	 * After an add to a new chapter, that chapter is the target.
	 */
	const addBeatEnhance: SubmitFunction = async ({ formData, cancel }) => {
		// a second click before the first add has come back would add the beat twice
		if (adding) return cancel();
		adding = true;
		const chosen = target;
		if (chosen !== 'new') {
			const saved = (await cardRefs[Number(chosen)]?.flush()) ?? true;
			if (!saved) {
				adding = false;
				cancel();
				const n = plan.planned.find((c) => String(c.id) === chosen)?.number;
				planRefusal = { error: `${n === undefined ? 'That chapter' : `Chapter ${n}`} has text that could not be saved. Fix that first.` };
				return;
			}
		}
		formData.set('target', chosen);
		return async ({ result, update }) => {
			planRefusal = result.type === 'failure' ? ((result.data ?? {}) as Refusal) : null;
			try {
				await update({ reset: false });
			} finally {
				adding = false;
			}
			if (result.type !== 'success') return;
			if (chosen === 'new' && typeof result.data?.cardId === 'number') picked = String(result.data.cardId);
			const notice = result.data?.toast as Toast | undefined;
			if (notice) toast(notice);
		};
	};

	/**
	 * A "−" on an added beat or chapter: every planned card saves what is typed first (the removal changes a card's
	 * stored beats, or deletes the card), then the page is re-read and shows what happened.
	 */
	const removeEnhance: SubmitFunction = async ({ cancel }) => {
		const saved = await Promise.all(plan.planned.map((c) => cardRefs[c.id]?.flush() ?? true));
		if (!saved.every(Boolean)) {
			cancel();
			planRefusal = { error: 'A planned chapter has text that could not be saved. Fix that first.' };
			return;
		}
		return async ({ result, update }) => {
			planRefusal = result.type === 'failure' ? ((result.data ?? {}) as Refusal) : null;
			await update({ reset: false });
			const notice = result.type === 'success' ? (result.data?.toast as Toast | undefined) : undefined;
			if (notice) toast(notice);
		};
	};

	/** The two asks, each a marked button. */
	const ASKS = [
		{ kind: 'next', label: 'Where next?' },
		{ kind: 'ending', label: 'How could this end?' },
	] as const;

	const failureText = $derived(
		plan.ask.failure === 'unreadable'
			? plan.ask.prose
				? 'The writer wrote text instead of directions. Ask again, or keep what it wrote as a draft.'
				: "The writer's reply could not be read as directions. Ask again."
			: plan.ask.failure === 'cut'
				? "The reply was cut off before it finished. Raise the writer's output limit, or ask for fewer chapters."
				: plan.ask.failure === 'error'
					? (plan.ask.error ?? 'The ask failed.')
					: null,
	);

	/**
	 * The heading of one ask's set: what was asked, the lean, and when (local time).
	 * @param ask the ask
	 */
	function headingOf(ask: { kind: 'next' | 'ending'; lean: string; count: number; createdAt: string }): string {
		const when = new Date(ask.createdAt.replace(' ', 'T') + 'Z');
		const time = Number.isNaN(when.getTime()) ? '' : when.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
		return [
			ask.kind === 'next' ? 'Where next?' : 'How could this end?',
			ask.kind === 'next' ? `next ${ask.count} chapters` : `in about ${ask.count} chapters`,
			ask.lean.trim() === '' ? null : `leaning toward ${ask.lean.trim()}`,
			time === '' ? null : time,
		]
			.filter((p): p is string => p !== null)
			.join(' · ');
	}
</script>

<svelte:head><title>Plan · {data.story.title} · OpenQuire</title></svelte:head>

<Shell section="stories" story={data.story} page="Plan">
	{#snippet left()}<StorySidebar story={data.story} cast={data.cast.members} />{/snippet}
	{#snippet center()}
		<section class="plan-page mx-auto grid max-w-2xl gap-4" id="plan-page">
			<div class="page-head">
				<h1>Plan</h1>
				<Button variant="ghost" size="sm" href="/stories/{plan.story.id}">← Back to story</Button>
			</div>

			{#key plan.story.id}
				<Card.Root size="sm" data-block="premise">
					<Card.Content class="grid gap-2">
						<AutosaveField {url} field="premise" bind:value={premise} label="Premise" id="story-premise" multiline story autogrow rows={4} />
						<p class="muted text-sm">What this story is: its theme, what it is written around, its tone. Sent with every request.</p>
					</Card.Content>
				</Card.Root>
			{/key}

			<Card.Root size="sm" data-block="outline">
				<Card.Header><Card.Title>Outline</Card.Title></Card.Header>
				<Card.Content class="grid gap-3">
					<ErrorSlot error={planRefusal?.error} link={planRefusal?.link} />
					{#each plan.written as row (row.chapterId)}
						<WrittenRow chapterId={row.chapterId} number={row.number} title={row.title} planned={row.planned} />
					{/each}
					{#each plan.planned as card, i (card.id)}
						<PlannedCard bind:this={cardRefs[card.id]} {card} first={i === 0} last={i === plan.planned.length - 1} submit={planEnhance} onfocus={(id) => (picked = String(id))} />
					{/each}
					{#if plan.planned.length === 0}
						<p class="muted text-sm" id="plan-empty">Nothing planned yet. Ask for directions below, or add a chapter by hand.</p>
					{/if}
					<form method="POST" action="?/addChapter" use:enhance={planEnhance}>
						<ActionButton label="+ Add a planned chapter" busyLabel="Adding…" variant="outline" />
					</form>
				</Card.Content>
			</Card.Root>

			<Card.Root size="sm" data-block="ask" id="ask-bar">
				<Card.Header><Card.Title>Ask the writer for directions</Card.Title></Card.Header>
				<Card.Content class="grid gap-3">
					<div class="ask-options">
						<input id="plan-lean" class="lean" bind:value={lean} maxlength={500} placeholder="Lean toward…" aria-label="Lean toward…" autocomplete="off" disabled={live} />
						<label class="count">
							over the next
							<select id="plan-count" bind:value={count} aria-label="How many chapters" disabled={live}>
								{#each [2, 3, 4, 5, 6] as n (n)}<option value={n}>{n}</option>{/each}
							</select>
							chapters
						</label>
					</div>
					<div class="ask-actions">
						{#if live}
							<span data-ask-status="live" role="status">The writer is thinking about directions…</span>
							<form method="POST" action="?/stopAsk" use:enhance={askEnhance} class="contents">
								<ActionButton label="■ Stop" busyLabel="Stopping…" variant="outline" size="sm" />
							</form>
						{:else}
							{#each ASKS as { kind, label } (kind)}
								<form method="POST" action="?/ask" use:enhance={askEnhance} class="contents">
									<input type="hidden" name="kind" value={kind} />
									<input type="hidden" name="count" value={count} />
									<input type="hidden" name="lean" value={lean} />
									<ActionButton model {label} busyLabel="Asking…" variant={kind === 'next' ? 'primary' : 'outline'} />
								</form>
							{/each}
						{/if}
						<span class="ask-meter" title="What the writer reads"><MeterBar {...plan.meter} /></span>
						{#if plan.ask.sentId}
							<Button variant="ghost" size="sm" href="/generations/{plan.ask.sentId}/request" onclick={(e: MouseEvent) => sentView?.open(e)}>what was sent</Button>
						{/if}
					</div>
					<ErrorSlot error={askRefusal?.error} link={askRefusal?.link} />
					{#if !live && failureText}
						<p class="ask-error" id="ask-failure" data-ask-failure={plan.ask.failure} role="alert">{failureText}</p>
						{#if plan.ask.prose}
							<form method="POST" action="?/useReplyAsDraft" use:enhance={askEnhance}>
								<ActionButton label="Use as draft" busyLabel="Keeping…" variant="outline" size="sm" />
							</form>
						{/if}
					{/if}
					{#if plan.ask.sentId}<SentView bind:this={sentView} generationId={plan.ask.sentId} />{/if}
				</Card.Content>
			</Card.Root>

			{#if plan.asks.some((a) => a.directions.length > 0)}
				<div class="target-line" id="plan-target-line">
					<label for="plan-target">Add beats to:</label>
					<select id="plan-target" value={target} onchange={(e) => (picked = e.currentTarget.value)}>
						{#each targets as t (t.value)}<option value={t.value}>{t.text}</option>{/each}
					</select>
				</div>
			{/if}

			{#each plan.asks as ask (ask.id)}
				<section class="ask-band" data-ask={ask.id}>
					<div class="band-head">
						<h2>{headingOf(ask)}</h2>
						<form method="POST" action="?/dismissRun" use:enhance={planEnhance}>
							<input type="hidden" name="id" value={ask.id} />
							<ActionButton variant="ghost" size="sm" label="Dismiss all" busyLabel="Dismissing…" />
						</form>
					</div>
					<div class="directions">
						{#each ask.directions as direction (direction.id)}
							<DirectionCard {direction} submit={planEnhance} addSubmit={addBeatEnhance} removeSubmit={removeEnhance} targetLabel={targetText} />
						{/each}
					</div>
				</section>
			{/each}
		</section>
	{/snippet}
</Shell>

<style>
	.ask-actions,
	.ask-options {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.6rem;
	}
	.lean {
		flex: 1 1 16rem;
		min-width: 0;
		height: 2.25rem;
		padding: 0 0.6rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--background);
		font: inherit;
		font-size: 0.9rem;
	}
	.count {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		color: var(--muted-foreground);
		font-size: 0.85rem;
		white-space: nowrap;
	}
	.count select {
		height: 2.25rem;
		padding: 0 0.4rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--background);
		color: var(--foreground);
		font: inherit;
	}
	.ask-meter {
		display: inline-flex;
		margin-left: auto;
	}
	.ask-error {
		margin: 0;
		color: var(--save-failed);
		font-size: 0.875rem;
	}
	.target-line {
		position: sticky;
		top: var(--topbar-h); /* the page scrolls under the top bar, which is this tall */
		z-index: 5;
		display: flex;
		align-items: center;
		gap: 0.6rem;
		padding: 0.5rem 0;
		background: var(--background);
		border-bottom: 1px solid var(--border);
		font-size: 0.9rem;
	}
	.target-line select {
		flex: 1 1 auto;
		min-width: 0;
		height: 2.25rem;
		padding: 0 0.4rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--background);
		color: var(--foreground);
		font: inherit;
	}
	.ask-band {
		display: grid;
		gap: 0.6rem;
		padding-top: 0.8rem;
		border-top: 1px solid var(--border);
	}
	.band-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.6rem;
	}
	.band-head h2 {
		font-size: 0.9rem;
		font-weight: 600;
	}
	.directions {
		display: grid;
		gap: 0.6rem;
	}
</style>
