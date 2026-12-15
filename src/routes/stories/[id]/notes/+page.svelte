<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import { invalidate } from '$app/navigation';
	import { page } from '$app/state';
	import Shell from '#lib/components/Shell.svelte';
	import StorySidebar from '#lib/components/stories/StorySidebar.svelte';
	import AutosaveField from '#lib/components/AutosaveField.svelte';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import Callout from '#lib/components/Callout.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import When from '#lib/components/When.svelte';
	import SuggestionCard from '#lib/components/notes/SuggestionCard.svelte';
	import * as Card from '#lib/components/ui/card/index';
	import { Button } from '#lib/components/ui/button/index';
	import { confirm as ask } from '#lib/client/confirm.svelte';
	import { applyAllConfirm, replaceSuggestionsConfirm, restoreNotesConfirm, RESTORE_SNAPSHOT_CONFIRM } from '#lib/client/confirm-texts';
	import { createGenerationStream } from '#lib/client/stream.svelte';
	import type { PageProps } from './$types';

	/**
	 * The suggestions screen of a story: the notes being autosaved, what the editor reads, the run's status, its
	 * suggestion cards, and the notes history. A run made anywhere lands here and is followed to its end.
	 */
	let { data, form }: PageProps = $props();

	const notes = $derived(data.notes);
	const story = $derived(data.story);
	const generation = $derived(notes.run?.generation ?? null);

	type Fail = { error?: string; link?: { href: string; label: string }; code?: string; count?: number; scope?: string };
	const failed = $derived((form ?? null) as Fail | null);
	/** A start refused on another page (the notes block, a chapter page, the offer), carried here with the navigation. */
	const carried = $derived(form ? null : (page.state.notesRefusal ?? null));
	const runRefusal = $derived(failed?.error && failed.scope === 'run' && failed.code !== 'pending' ? failed : carried);
	const cardsRefusal = $derived(failed?.error && failed.scope === 'cards' ? failed : null);
	const historyRefusal = $derived(failed?.error && failed.scope === 'history' ? failed : null);
	const refusalFor = (id: number) => (failed?.error && failed.scope === `suggestion-${id}` ? failed : null);

	const stream = createGenerationStream();
	let followed = $state<number | null>(null);
	/** The page is re-reading the run after it ended. */
	let refreshing = $state(false);
	const live = $derived(stream.live || refreshing || generation?.live === true);

	const newest = $derived([...notes.chapters].sort((a, b) => b.number - a.number)[0] ?? null);
	const applicable = $derived(notes.suggestions.filter((s) => s.state === 'pending' && s.applicable).length);
	const canRun = $derived(!live && notes.chapters.length > 0 && notes.editor.configured);

	/** The run ended: re-read its outcome and suggestions. */
	async function ended(): Promise<void> {
		refreshing = true;
		try {
			await invalidate('openquire:notes');
		} finally {
			refreshing = false;
		}
	}

	// A live run (just started, or found by a reload) is followed to its end.
	$effect(() => {
		const id = generation?.live ? generation.id : null;
		if (id === null || followed === id) return;
		untrack(() => {
			followed = id;
			stream.attach(id, () => void ended());
		});
	});

	onDestroy(() => stream.detach());

	/** Notes were saved: re-read the state (the cards' applicability follows). */
	const refresh = () => invalidate('openquire:notes');

	/** Stops a live run. */
	async function stop(): Promise<void> {
		if (!generation) return;
		await fetch(`/api/generations/${generation.id}/abort`, { method: 'POST' });
	}

	/** Set while the replace=1 of a confirmed start-over is posted. */
	let replaceNext = false;

	/**
	 * Suggest and Build notes: a refusal for undecided suggestions is turned into the start-again question, and the
	 * confirmed post carries replace=1; every other result is applied (a success redirects to this screen).
	 */
	const runSubmit: SubmitFunction = ({ formData, formElement, submitter }) => {
		if (replaceNext) formData.set('replace', '1');
		replaceNext = false;
		return async ({ result, update }) => {
			if (result.type === 'failure') {
				const d = result.data as { code?: string; count?: number };
				if (d.code === 'pending') {
					// apply the refusal so the button stops waiting, then ask; the panel shows no refusal for it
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

	/** Apply all and Restore: the page is re-read like a card's own form. */
	const otherSubmit: SubmitFunction = () => async ({ update }) => {
		await update({ reset: false });
	};

	const sentHref = $derived(generation ? `/generations/${generation.id}/request` : null);
</script>

<svelte:head><title>Story notes · suggestions · {story.title} · OpenQuire</title></svelte:head>

<Shell section="stories" story={story} page="Story notes">
	{#snippet left()}<StorySidebar story={data.story} cast={data.cast.members} />{/snippet}
	{#snippet center()}
		<div class="center-stack" id="notes-screen">
			<div class="page-head">
				<h1>Story notes · suggestions</h1>
				<Button variant="ghost" size="sm" href="/stories/{story.id}">← Back to the story</Button>
			</div>

			<AutosaveField url="/api/stories/{story.id}/autosave" field="notes" value={notes.story.notes} label="Story notes" multiline story autogrow id="story-notes" onsaved={refresh} />

			{#if live}
				<div class="run-line" data-run-status="reading">
					<span class="reading">the editor is reading…</span>
					{#if generation}
						<ActionButton label="Stop" busyLabel="Stopping…" variant="destructive" size="sm" onclick={async () => { await stop(); return 'ok'; }} />
					{/if}
				</div>
			{:else if notes.run?.outcome === 'unreadable'}
				<Callout tone="warn">The editor's reply could not be read. Check again, or look at the raw reply.</Callout>
				{#if notes.run.reply}
					<details class="raw"><summary>The raw reply</summary><pre>{notes.run.reply}</pre></details>
				{/if}
			{:else if notes.run?.outcome === 'cut'}
				<Callout tone="warn">The editor's reply was cut off at its output limit. Raise the editor's max output tokens, then check again.</Callout>
				{#if notes.run.reply}
					<details class="raw"><summary>The raw reply</summary><pre>{notes.run.reply}</pre></details>
				{/if}
			{:else if generation?.status === 'error'}
				<Callout tone="error">{generation.error ?? 'The editor failed.'}</Callout>
			{:else if generation?.status === 'aborted'}
				<Callout tone="info">Stopped before the editor finished.</Callout>
			{:else if notes.run?.outcome === 'ok' && notes.run.found === 0}
				<Callout tone="success">The editor has nothing to change in the notes.</Callout>
			{/if}

			{#if notes.suggestions.length > 0}
				<div class="cards-head">
					<h2>Suggestions</h2>
					<div class="counts muted">{notes.counts.pending} pending · {notes.counts.applied} applied · {notes.counts.skipped} skipped</div>
					{#if applicable >= 2}
						<form method="post" action="?/applyAll" use:enhance={otherSubmit} class="contents">
							<ActionButton label="Apply all ({applicable})" busyLabel="Applying…" size="sm" confirm={applyAllConfirm(applicable)} disabled={live} />
						</form>
					{/if}
				</div>
				<ErrorSlot error={cardsRefusal?.error} link={cardsRefusal?.link} />
				{#if form?.scope === 'cards' && form?.ok && !failed?.error}
					<Callout tone="success">Applied {form.applied}. {form.left === 0 ? 'Nothing is left pending.' : `${form.left} still pending.`}</Callout>
				{/if}
				<div class="cards">
					{#each notes.suggestions as s (s.id)}
						<SuggestionCard suggestion={s} where={data.where[s.id] ?? ''} refusal={refusalFor(s.id)} disabled={live} />
					{/each}
				</div>
			{/if}

			{#if notes.snapshots.length > 0}
				<section class="history" id="notes-history">
					<h2>History</h2>
					<ErrorSlot error={historyRefusal?.error} link={historyRefusal?.link} />
					{#if notes.restore}
						<form method="post" action="?/restore" use:enhance={otherSubmit} class="restore-before">
							<input type="hidden" name="snapshot" value={notes.restore.snapshotId} />
							<ActionButton
								label="Restore notes from before these suggestions"
								busyLabel="Restoring…"
								variant="outline"
								size="sm"
								confirm={restoreNotesConfirm(notes.restore.changedSince)}
								disabled={live}
							/>
						</form>
					{/if}
					<ul class="snapshots">
						{#each notes.snapshots as s (s.id)}
							<li>
								<span class="when"><When at={s.createdAt} /></span>
								<span class="what">{s.reason === 'suggestions' ? 'before suggestions' : 'before a restore'}</span>
								{#if s.current}
									<span class="current">current</span>
								{:else}
									<form method="post" action="?/restore" use:enhance={otherSubmit} class="contents">
										<input type="hidden" name="snapshot" value={s.id} />
										<ActionButton label="Restore" busyLabel="Restoring…" variant="ghost" size="xs" confirm={RESTORE_SNAPSHOT_CONFIRM} disabled={live} />
									</form>
								{/if}
							</li>
						{/each}
					</ul>
				</section>
			{/if}
		</div>
	{/snippet}
	{#snippet right()}
		<div class="side-stack" id="notes-run">
			<Card.Root size="sm">
				<Card.Header><Card.Title>Ask the editor</Card.Title></Card.Header>
				<Card.Content>
					<div class="run-stack">
						<p class="muted run-hint">The editor reads and proposes changes to the notes. Nothing changes until you apply a suggestion.</p>
						{#if !notes.editor.configured}
							<p class="run-missing">No editor model is set. <a href={notes.editor.settingsHref}>Choose one</a> first.</p>
						{/if}
						{#if notes.chapters.length === 0}
							<p class="run-missing">No chapters yet; import or write one first.</p>
						{:else}
							<form method="post" action="?/suggest" use:enhance={runSubmit} class="run-form">
								<label for="read-from">Read from</label>
								<select id="read-from" name="chapter" disabled={!canRun}>
									{#each notes.chapters as c (c.id)}
										<option value={c.id} selected={c.id === newest?.id}>Chapter {c.number}{c.title ? ` · ${c.title}` : ''}</option>
									{/each}
								</select>
								<ActionButton label="Suggest from chapter" busyLabel="Starting…" size="sm" disabled={!canRun} model />
							</form>
							<form method="post" action="?/distill" use:enhance={runSubmit} class="run-form">
								<ActionButton label="Build notes from the story" busyLabel="Starting…" variant="outline" size="sm" disabled={!canRun} model />
							</form>
						{/if}
						<ErrorSlot error={runRefusal?.error} link={runRefusal?.link} />
					</div>
				</Card.Content>
			</Card.Root>

			{#if notes.run}
				<Card.Root size="sm">
					<Card.Header><Card.Title>This run</Card.Title></Card.Header>
					<Card.Content>
						<div class="run-meta">
							<p>{notes.run.kind === 'distill' ? 'Built from every chapter' : notes.run.chapter ? `Read Chapter ${notes.run.chapter.number}` : 'Read one chapter'}</p>
							{#if sentHref}<a class="sent" href={sentHref}>what was sent</a>{/if}
						</div>
						{#if !live && notes.run.reasoning.trim()}
							<details class="reasoning" id="notes-reasoning">
								<summary>How the editor read it</summary>
								<pre>{notes.run.reasoning}</pre>
							</details>
						{/if}
					</Card.Content>
				</Card.Root>
			{/if}
		</div>
	{/snippet}
</Shell>

<style>
	.center-stack {
		display: flex;
		flex-direction: column;
		gap: 1rem;
	}
	.side-stack {
		display: flex;
		flex-direction: column;
		gap: 1rem;
	}
	.run-stack {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
	}
	.run-hint,
	.run-missing {
		margin: 0;
		font-size: 0.82rem;
	}
	.run-missing a {
		text-decoration: underline;
	}
	.run-form {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	.run-form label {
		font-size: 0.78rem;
		color: var(--muted-foreground);
	}
	.run-form select {
		width: 100%;
		padding: 0.35rem 0.5rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--card);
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
	.cards-head {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		flex-wrap: wrap;
	}
	.cards-head h2,
	.history h2 {
		margin: 0;
		font-size: 1.05rem;
	}
	.counts {
		font-size: 0.8rem;
	}
	.cards {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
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
		align-items: center;
		gap: 0.5rem;
		font-size: 0.82rem;
	}
	.snapshots .what {
		color: var(--muted-foreground);
	}
	.snapshots .current {
		color: var(--save-saved);
		font-size: 0.75rem;
		font-weight: 600;
	}
	.run-meta {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		font-size: 0.82rem;
	}
	.run-meta p {
		margin: 0;
	}
	.sent {
		color: var(--muted-foreground);
		text-decoration: underline;
	}
</style>
