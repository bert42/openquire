<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AutosaveField from '#lib/components/AutosaveField.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import { createFollower } from '#lib/client/follower.svelte';
	import { refusalIn, type ChapterScope } from '#lib/results/scopes';
	import type { ChapterSummary } from '#lib/server/data';

	/**
	 * A chapter's summary: what the writer gets in place of the chapter once it is older than the story's window. The
	 * text is the author's to correct (it autosaves); the editor writes it on Write summary / Write again, and the run is
	 * followed to its end. It says when the chapter text changed since the summary was written. The section is folded
	 * away until there is something to look at.
	 */
	let { chapterId, summary, form }: { chapterId: number; summary: ChapterSummary; form: unknown } = $props();

	let text = $state(untrack(() => summary.text));
	// The server's copy: AutosaveField keeps unsaved typing over it.
	$effect(() => {
		text = summary.text;
	});
	const refusal = $derived(refusalIn<ChapterScope>(form, 'summary'));
	const run = createFollower({ stored: () => (summary.generationId !== null ? { id: summary.generationId, live: true } : null), refresh: () => invalidateAll() });
	const live = $derived(run.live);
	const has = $derived(summary.text.trim() !== '');
	/** The one-line state beside the heading. */
	const stateLine = $derived(live ? 'being written…' : !has ? 'none yet' : summary.stale ? 'out of date' : 'written');
	/** Open when there is something to act on; the author's own toggling is kept after that. */
	let open = $state(untrack(() => summary.state === 'running' || summary.state === 'failed' || summary.stale));
	$effect(() => {
		if (live || refusal) open = true;
	});
</script>

<details class="chapter-summary" data-block="chapter-summary" data-summary-state={live ? 'running' : summary.state} bind:open>
	<summary><span class="heading">Summary</span> <span class="muted" data-summary-line>{stateLine}</span></summary>
	<div class="body">
		{#if live}
			<div class="run-line">
				<span class="reading">Writing the summary…</span>
				<ActionButton label="Stop" busyLabel="Stopping…" variant="destructive" size="sm" onclick={() => run.stop()} />
			</div>
			{#if has}<p class="story-text current">{summary.text}</p>{/if}
		{:else}
			<AutosaveField
				url="/api/chapters/{chapterId}/autosave"
				field="summary"
				bind:value={text}
				label="Summary of this chapter"
				id="chapter-summary"
				multiline
				autogrow
				rows={4}
				placeholder="No summary yet."
				onsaved={() => invalidateAll()}
			/>
			{#if summary.stale}<p class="stale" data-summary-stale>The chapter changed since this summary was written.</p>{/if}
			{#if summary.state === 'failed'}<p class="failed" role="alert">{summary.error}</p>{/if}
			{#if run.error}<p class="failed" role="alert">{run.error}</p>{/if}
			<div class="actions">
				{#if summary.available === 'ok'}
					<form method="post" action="?/writeSummary" use:enhance class="contents">
						<ActionButton model variant="outline" size="sm" label={has ? 'Write again' : 'Write summary'} busyLabel="Starting…" />
					</form>
				{:else if summary.available === 'trial'}
					<span class="muted" data-summary-unavailable="trial">Not available on the free trial. <a href="/settings/connections">Add your own API key</a> to use summaries.</span>
				{:else}
					<span class="muted" data-summary-unavailable="no-editor">Set up the editor in <a href="/settings/editor">Settings › Editor</a> to write summaries.</span>
				{/if}
			</div>
			<ErrorSlot error={refusal?.error ?? null} link={refusal?.link ?? null} />
		{/if}
		<p class="muted hint">
			{#if summary.on}
				The writer gets this in place of the chapter once it is older than the chapters kept in full. Without a summary the chapter goes in full.
			{:else}
				Used when this story sends older chapters as summaries.
			{/if}
			<a href="/stories/{summary.storyId}/writer#older-chapters">Open Older chapters</a>
		</p>
	</div>
</details>

<style>
	.chapter-summary {
		/* no wider than the chapter text under it (the reading measure) */
		max-width: 40rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--card);
	}
	.chapter-summary > summary {
		padding: 0.5rem 0.75rem;
		cursor: pointer;
		font-size: 0.9rem;
	}
	.chapter-summary > summary::before {
		content: '▸';
		display: inline-block;
		width: 1rem;
		color: var(--muted-foreground);
		transition: transform 0.12s;
	}
	.chapter-summary[open] > summary::before {
		transform: rotate(90deg);
	}
	.chapter-summary > summary:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.heading {
		margin-right: 0.5rem;
		font-weight: 600;
	}
	.body {
		display: grid;
		gap: 0.6rem;
		padding: 0 0.75rem 0.75rem;
	}
	.run-line,
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.75rem;
	}
	.reading {
		color: var(--muted-foreground);
		font-style: italic;
	}
	.current,
	.stale,
	.failed,
	.hint {
		margin: 0;
	}
	.stale {
		color: var(--muted-foreground);
		font-size: 0.9rem;
	}
	.failed {
		color: var(--save-failed);
		font-size: 0.9rem;
	}
	.hint {
		font-size: 0.85rem;
	}
</style>
