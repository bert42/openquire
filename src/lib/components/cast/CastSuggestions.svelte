<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { invalidate } from '$app/navigation';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import Callout from '#lib/components/Callout.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import When from '#lib/components/When.svelte';
	import SuggestionCard from '#lib/components/notes/SuggestionCard.svelte';
	import CastPersonCard from './CastPersonCard.svelte';
	import { confirm as ask } from '#lib/client/confirm.svelte';
	import { replaceSuggestionsConfirm, restoreCastConfirm } from '#lib/client/confirm-texts';
	import { createFollower } from '#lib/client/follower.svelte';
	import { submitting } from '#lib/client/results.svelte';
	import { personScope, refusalIn, suggestionScope, type CastScope } from '#lib/results/scopes';
	import type { CastField, CastSuggestState, CastSuggestionView } from '#lib/server/data';

	type Props = {
		/** The block's state (data.castSuggestions.state). */
		view: CastSuggestState;
		/** The ids of the story's cast as it is now: a suggestion for someone else says she left. */
		memberIds: number[];
		/** The story the block belongs to. */
		storyId: number;
		/** The page's applied form result, for the refusals and the Apply all notice. */
		form: unknown;
		/**
		 * Saves typing still pending in the member panel (and holds the panel until afterWrite); awaited before an Apply,
		 * Apply all or Restore goes out, so the server applies on the saved text and no late save writes over the result.
		 * False (the save failed) cancels the post, which then says so.
		 */
		beforeWrite?: () => Promise<boolean>;
		/** Called after an Apply, Apply all or Restore was applied and the page re-read; changed: it succeeded. */
		afterWrite?: (changed: boolean) => void;
	};

	/**
	 * The Cast page's "From the chapters" block, the cast's counterpart of the notes suggestions screen: Suggest from the
	 * newest chapter and Read every chapter (model buttons; a start over undecided suggestions asks first), how far
	 * behind the cast is, the live run with Stop, its outcome, the suggestions grouped by character as cards (where each
	 * lands, the change, the reason, the chapter and the other stories a sheet change reaches) with Apply, Skip and Apply
	 * all, the people of the chapters who are not in the cast yet (each a card with Add to cast and Skip; Apply all never
	 * adds anyone), and the earlier versions with Restore. It works on an empty cast too: the run then only finds people. A live run (just started, or found by a reload) is followed to its end.
	 */
	let { view, memberIds, storyId, form, beforeWrite, afterWrite }: Props = $props();

	/** Where a field's change lands, as the card's head says it. */
	const PLACE: Record<CastField, string> = {
		personality: 'Personality · every story',
		looks: 'Looks · every story',
		voice: 'Voice · every story',
		story: 'In this story',
	};
	/** A pending card whose passage is gone (mirrors castsuggest's CANNOT_APPLY_TEXT). */
	const CANNOT_APPLY = 'This passage is no longer in the text, so the change cannot be applied.';
	/** An Apply, Apply all or Restore stopped because what was typed in In this story could not be saved. */
	const NOT_SAVED = 'In this story could not be saved, so nothing was applied. Try again once it saves.';
	/** A pending card whose character left the cast (mirrors castsuggest's GONE_MEMBER_TEXT). */
	const GONE_MEMBER = "This character is no longer in the story's cast.";

	const generation = $derived(view.run?.generation ?? null);
	const started = $derived(refusalIn<CastScope>(form, 'run'));
	/** A refused start; one for undecided suggestions is asked about instead (runSubmit), so it shows nothing here. */
	const runRefusal = $derived(started && started.code !== 'pending' ? started : null);
	const cardsRefusal = $derived(refusalIn<CastScope>(form, 'cards'));
	const historyRefusal = $derived(refusalIn<CastScope>(form, 'history'));
	/**
	 * The refusal for one card, if the last refused action was that card's.
	 * @param id the suggestion
	 */
	const refusalFor = (id: number) => refusalIn<CastScope>(form, suggestionScope(id));
	/** The Apply all result, when the last action was one. */
	const appliedAll = $derived.by(() => {
		const f = form as { scope?: unknown; ok?: unknown; applied?: unknown; left?: unknown } | null | undefined;
		return f?.scope === 'cards' && f.ok === true && typeof f.applied === 'number' && typeof f.left === 'number' ? { applied: f.applied, left: f.left } : null;
	});

	const run = createFollower({ stored: () => generation, refresh: () => invalidate('openquire:cast-suggestions') });
	const live = $derived(run.live);

	/** True while or after a distill that covers only some of the chapters: a story read in parts, or one that stopped part-way. */
	const inParts = $derived(view.run?.kind === 'distill' && view.newest !== null && (view.run.readFrom > 1 || view.run.readTo < view.newest.number));
	/** The line shown while the editor reads; a story read in parts names the chapters of the part. */
	const readingLine = $derived(
		inParts && view.run && view.newest
			? `the editor is reading chapters ${view.run.readFrom} to ${view.run.readTo} of ${view.newest.number}…`
			: 'the editor is reading…',
	);
	/** What the newest run read, once it is not live: a distill that did not reach the newest chapter says how far it got. */
	const readLine = $derived.by(() => {
		const r = view.run;
		if (!r) return '';
		if (r.kind !== 'distill') return r.chapter ? `Read chapter ${r.chapter.number}` : 'Read one chapter';
		if (live || r.outcome !== 'ok' || !view.newest || r.readTo >= view.newest.number) return 'Read every chapter';
		return `Read chapters 1 to ${r.readTo} of ${view.newest.number}`;
	});

	const canRun = $derived(!live && view.newest !== null && view.configured);
	const peoplePending = $derived(view.people.filter((p) => p.state === 'pending').length);
	const behind = $derived(view.lastRead !== null && view.newest !== null && view.newest.number > view.lastRead);
	const applicable = $derived(view.suggestions.filter((s) => s.state === 'pending' && s.applicable).length);
	const sentHref = $derived(generation ? `/generations/${generation.id}/request` : null);

	/** The suggestions grouped by character, in the order each first appears; each card keeps its number in the set. */
	const groups = $derived.by(() => {
		const byId = new Map<number, { characterId: number; name: string; items: { s: CastSuggestionView; n: number }[] }>();
		view.suggestions.forEach((s, i) => {
			let g = byId.get(s.characterId);
			if (!g) {
				g = { characterId: s.characterId, name: s.characterName, items: [] };
				byId.set(s.characterId, g);
			}
			g.items.push({ s, n: i + 1 });
		});
		return [...byId.values()];
	});

	/** Set while the replace=1 of a confirmed start-over is posted. */
	let replaceNext = false;

	/**
	 * Suggest and Read every chapter: a refusal for undecided suggestions is turned into the start-again question, and the
	 * confirmed post carries replace=1; every other result is applied (a success re-reads the block, which follows the run).
	 */
	const runSubmit: SubmitFunction = ({ formData, formElement, submitter }) => {
		if (replaceNext) formData.set('replace', '1');
		replaceNext = false;
		return async ({ result, update }) => {
			if (result.type === 'failure') {
				const d = result.data as { code?: string; count?: number };
				if (d.code === 'pending') {
					// apply the refusal so the button stops waiting, then ask; the block shows no refusal for it
					await update();
					if (await ask(replaceSuggestionsConfirm(d.count ?? 0), { ok: 'Start again' })) {
						replaceNext = true;
						formElement.requestSubmit(submitter ?? undefined);
					}
					return;
				}
			}
			await update();
		};
	};

	/** Where the last Apply all or Restore was stopped by a failed save, or null. */
	let blockedAt = $state<'cards' | 'history' | null>(null);

	/**
	 * Waits for the member panel's pending typing to be saved; false when it could not be.
	 */
	const saveFirst = async (): Promise<boolean> => (await beforeWrite?.()) !== false;

	/**
	 * The submit of Apply all or Restore: the member panel's typing is saved first (a failed save cancels the post and
	 * says so in the block's place), the page is re-read, then the page is told.
	 * @param place where a failed save is said
	 */
	const writeSubmit = (place: 'cards' | 'history') =>
		submitting({
			before: async () => {
				blockedAt = null;
				const ok = await saveFirst();
				if (!ok) blockedAt = place;
				return ok;
			},
			after: (result) => afterWrite?.(result.type === 'success'),
		});
	const allSubmit = writeSubmit('cards');
	const restoreSubmit = writeSubmit('history');
	/** Stop: the page is re-read; the run's own end is followed by the stream. */
	const stopSubmit = submitting();
</script>

<section class="cast-suggestions" id="cast-suggestions" data-block="cast-suggestions" aria-labelledby="cast-suggestions-title">
	<h2 id="cast-suggestions-title">From the chapters</h2>
	<div class="cs-run" id="cast-run">
		<p class="muted cs-hint">
			The editor reads the chapters and proposes changes to each member's Personality, Looks, Voice and In this story, and the people in them who are not in the cast yet. Nothing changes until you apply a
			suggestion or add someone.
		</p>
		{#if !view.configured}
			<p class="cs-missing">No editor model is set. <a href={view.settingsHref}>Choose one</a> first.</p>
		{/if}
		{#if view.newest === null}
			<p class="cs-missing">No chapters yet; import or write one first.</p>
		{:else}
			<div class="cs-buttons">
				<form method="post" action="?/suggestCast" use:enhance={runSubmit} class="contents">
					<ActionButton label="Suggest from chapter {view.newest.number}" busyLabel="Starting…" size="sm" disabled={!canRun} model />
				</form>
				<form method="post" action="?/distillCast" use:enhance={runSubmit} class="contents">
					<ActionButton label="Read every chapter" busyLabel="Starting…" variant="outline" size="sm" disabled={!canRun} model />
				</form>
			</div>
			{#if behind}
				<p class="muted cs-line" data-cast-behind>Last read: chapter {view.lastRead}. Newest: chapter {view.newest.number}.</p>
			{:else if view.lastRead === null}
				<p class="muted cs-line" data-cast-unread>The editor has not read the chapters for the cast yet.</p>
			{/if}
		{/if}
		<ErrorSlot error={runRefusal?.error} link={runRefusal?.link} />
	</div>

	{#if live}
		<div class="run-line" data-run-status="reading">
			<span class="reading" data-reading>{readingLine}</span>
			{#if generation}
				<form method="post" action="?/stopCast" use:enhance={stopSubmit} class="contents">
					<ActionButton label="Stop" busyLabel="Stopping…" variant="destructive" size="sm" />
				</form>
			{/if}
		</div>
	{:else if run.error}
		<p class="error" role="alert" id="cast-lost">{run.error}</p>
	{:else if view.run?.outcome === 'unreadable'}
		<Callout tone="warn">The editor's reply could not be read. Check again, or look at the raw reply.</Callout>
		{#if view.run.reply}
			<details class="raw"><summary>The raw reply</summary><pre>{view.run.reply}</pre></details>
		{/if}
	{:else if view.run?.outcome === 'cut'}
		<Callout tone="warn">The editor's reply was cut off at its output limit. Raise the editor's max output tokens, then check again.</Callout>
		{#if view.run.reply}
			<details class="raw"><summary>The raw reply</summary><pre>{view.run.reply}</pre></details>
		{/if}
	{:else if generation?.status === 'error'}
		<Callout tone="error">{generation.error ?? 'The editor failed.'}</Callout>
	{:else if generation?.status === 'aborted'}
		<Callout tone="info">Stopped before the editor finished.</Callout>
	{:else if view.run?.outcome === 'ok' && view.run.found === 0}
		<Callout tone="success">The editor has nothing to change in the cast, and found nobody missing from it.</Callout>
		<p class="muted cs-line" data-cast-nothing-hint>Expected a change, or someone who is missing? A stronger editor model reads more closely: <a href={view.settingsHref}>editor settings</a>.</p>
	{/if}

	{#if view.run}
		<div class="run-meta">
			<span data-run-read>{readLine}</span>
			{#if sentHref}<a class="sent" href={sentHref}>what was sent</a>{/if}
		</div>
		{#if !live && view.run.reasoning.trim()}
			<details class="reasoning" id="cast-reasoning">
				<summary>How the editor read it</summary>
				<pre>{view.run.reasoning}</pre>
			</details>
		{/if}
	{/if}

	{#if view.people.length > 0}
		<div class="cards-head" id="cast-people">
			<h3>New people</h3>
			<div class="counts muted">{peoplePending} to decide · {view.people.length - peoplePending} decided</div>
		</div>
		<div class="cards">
			{#each view.people as p (p.id)}
				<CastPersonCard person={p} {storyId} refusal={refusalIn<CastScope>(form, personScope(p.id))} disabled={live} afterAdd={(result) => afterWrite?.(result.type === 'success')} />
			{/each}
		</div>
	{/if}

	{#if view.suggestions.length > 0}
		<div class="cards-head">
			<h3>Suggestions</h3>
			<div class="counts muted">{view.counts.pending} pending · {view.counts.applied} applied · {view.counts.skipped} skipped</div>
			{#if applicable >= 2}
				<form method="post" action="?/applyAllCast" use:enhance={allSubmit} class="contents">
					<ActionButton label="Apply all ({applicable})" busyLabel="Applying…" size="sm" disabled={live} />
				</form>
			{/if}
		</div>
		<div id="cast-cards-refusal">
			<ErrorSlot error={blockedAt === 'cards' ? NOT_SAVED : cardsRefusal?.error} link={blockedAt === 'cards' ? undefined : cardsRefusal?.link} />
		</div>
		{#if appliedAll && !cardsRefusal}
			<Callout tone="success">Applied {appliedAll.applied}. {appliedAll.left === 0 ? 'Nothing is left pending.' : `${appliedAll.left} still pending.`}</Callout>
		{/if}
		{#each groups as g (g.characterId)}
			<div class="group" data-cast-group={g.characterId}>
				<h3 class="group-name font-story">{g.name}</h3>
				<div class="cards">
					{#each g.items as { s, n } (s.id)}
						{#snippet details()}
							{#if s.chapter !== null || s.alsoIn.length > 0}
								<p class="cs-details">
									{#if s.chapter !== null}<span>chapter {s.chapter}</span>{/if}
									{#if s.alsoIn.length > 0}<span>Also changes {s.characterName} in: {s.alsoIn.join(', ')}.</span>{/if}
								</p>
							{/if}
						{/snippet}
						<SuggestionCard
							suggestion={{ id: s.id, op: s.op, old: s.old, next: s.new, reason: s.reason, state: s.state, applicable: s.applicable, n }}
							place={PLACE[s.field]}
							goneText={memberIds.includes(s.characterId) ? CANNOT_APPLY : GONE_MEMBER}
							applyWhenGone={false}
							editable={false}
							showNextWhenGone={false}
							applyAction="?/applyCast"
							skipAction="?/skipCast"
							{details}
							beforeApply={saveFirst}
							blockedText={NOT_SAVED}
							afterApply={(result) => afterWrite?.(result.type === 'success')}
							refusal={refusalFor(s.id)}
							disabled={live}
						/>
					{/each}
				</div>
			</div>
		{/each}
	{/if}

	{#if view.history.length > 0}
		<section class="history" id="cast-history">
			<h3>Earlier versions</h3>
			<ErrorSlot error={blockedAt === 'history' ? NOT_SAVED : historyRefusal?.error} link={blockedAt === 'history' ? undefined : historyRefusal?.link} />
			<ul class="snapshots">
				{#each view.history as h (h.id)}
					<li>
						<span class="who">{h.characterName}</span>
						<span class="when"><When at={h.createdAt} /></span>
						<span class="what">{h.reason === 'suggestions' ? 'before suggestions' : 'before a restore'}</span>
						<form method="post" action="?/restoreCast" use:enhance={restoreSubmit} class="contents">
							<input type="hidden" name="snapshot" value={h.id} />
							<ActionButton label="Restore" busyLabel="Restoring…" variant="ghost" size="xs" confirm={restoreCastConfirm(h.characterName, h.changedSince)} confirmLabel="Restore" disabled={live} />
						</form>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
</section>

<style>
	.cast-suggestions {
		display: flex;
		flex-direction: column;
		gap: 0.9rem;
		min-width: 0;
		padding: 1rem;
		border: 1px solid var(--border);
		border-radius: calc(var(--radius) + 2px);
		background: var(--card);
	}
	h2 {
		margin: 0;
		font-size: 1.05rem;
	}
	h3 {
		margin: 0;
		font-size: 0.95rem;
	}
	.cs-run {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}
	.cs-hint,
	.cs-missing,
	.cs-line {
		margin: 0;
		font-size: 0.82rem;
	}
	.cs-line a,
	.cs-missing a {
		text-decoration: underline;
	}
	.cs-buttons {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	.run-line {
		display: flex;
		align-items: center;
		gap: 0.75rem;
	}
	.reading {
		color: var(--muted-foreground);
		font-style: italic;
	}
	.run-meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.75rem;
		color: var(--muted-foreground);
		font-size: 0.8rem;
	}
	.sent {
		text-decoration: underline;
	}
	.cards-head {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		flex-wrap: wrap;
		border-top: 1px solid var(--border);
		padding-top: 0.9rem;
	}
	.counts {
		font-size: 0.8rem;
	}
	.group {
		display: flex;
		flex-direction: column;
		gap: 0.45rem;
	}
	.group-name {
		font-size: 1.05rem;
	}
	.cards {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
	}
	.cs-details {
		display: flex;
		flex-wrap: wrap;
		gap: 0.15rem 0.75rem;
		margin: 0.3rem 0 0;
		color: var(--muted-foreground);
		font-size: 0.78rem;
		overflow-wrap: anywhere;
	}
	.raw pre,
	.reasoning pre {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font-size: 0.8rem;
		background: var(--muted);
		padding: 0.5rem;
		border-radius: var(--radius);
	}
	.raw summary,
	.reasoning summary {
		cursor: pointer;
		color: var(--muted-foreground);
		font-size: 0.82rem;
	}
	.history {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		border-top: 1px solid var(--border);
		padding-top: 0.9rem;
	}
	.snapshots {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
	}
	.snapshots li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem 0.5rem;
		font-size: 0.82rem;
	}
	.snapshots .who {
		font-weight: 600;
	}
	.snapshots .what {
		color: var(--muted-foreground);
	}
</style>
