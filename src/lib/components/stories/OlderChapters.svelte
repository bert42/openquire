<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import * as Card from '#lib/components/ui/card/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import { createFollower } from '#lib/client/follower.svelte';
	import { refusalIn, type WriterScope } from '#lib/results/scopes';
	import { runningLine, standingLine } from '#lib/text/summaries';
	import type { SummaryStanding } from '#lib/server/data';

	/**
	 * The Older chapters card of a story's Writer page: whether older chapters go to the writer as summaries, how many
	 * of the newest stay in full, where the story stands, and the catch-up that writes the missing summaries. A live
	 * summary run (just started, or found by a reload) is followed to its end; a catch-up's next run is picked up when
	 * the page is re-read.
	 */
	let { standing, form }: { standing: SummaryStanding; form: unknown } = $props();

	/** How many saves of the options are out; the switch and the number stay usable meanwhile, and the last post wins. */
	let saves = $state(0);
	const saving = $derived(saves > 0);
	/** The switch and the number: the author's choice at once, the saved state again when the page data changes. */
	let on = $state(untrack(() => standing.on));
	let full = $state(untrack(() => String(standing.full)));
	$effect(() => {
		const saved = { on: standing.on, full: String(standing.full) };
		untrack(() => {
			if (optionsRefusal || saves > 0) return; // a refused number stays as typed, and so does a choice still being saved
			on = saved.on;
			full = saved.full;
		});
	});
	const optionsRefusal = $derived(refusalIn<WriterScope>(form, 'older'));
	const runRefusal = $derived(refusalIn<WriterScope>(form, 'summaries'));

	const run = createFollower({ stored: () => (standing.running ? { id: standing.running.generationId, live: true } : null), refresh: () => invalidateAll() });
	const live = $derived(run.live);
</script>

<Card.Root size="sm" id="older-chapters" data-block="older-chapters">
	<Card.Header><Card.Title>Older chapters</Card.Title></Card.Header>
	<Card.Content class="grid gap-3">
		<form
			method="POST"
			action="?/olderChapters"
			class="options"
			novalidate
			use:enhance={() => {
				saves += 1;
				return async ({ update }) => {
					await update({ reset: false });
					saves -= 1;
				};
			}}
		>
			<label class="switch-row">
				<!-- never disabled while a save is out: a disabled box is left out of the next post, which would switch it off -->
				<input type="checkbox" role="switch" name="on" value="1" bind:checked={on} onchange={(e) => e.currentTarget.form?.requestSubmit()} />
				<span>Send older chapters as summaries</span>
			</label>
			<label class="full-row">
				<span>Keep the last</span>
				<input
					type="number"
					name="full"
					min="1"
					max="50"
					step="1"
					inputmode="numeric"
					class="full-input"
					aria-label="How many of the newest chapters stay in full"
					aria-invalid={optionsRefusal ? 'true' : undefined}
					bind:value={full}
					onchange={(e) => e.currentTarget.form?.requestSubmit()}
				/>
				<span>in full</span>
				{#if saving}<span class="muted">Saving…</span>{/if}
			</label>
			<ErrorSlot error={optionsRefusal?.error ?? null} link={optionsRefusal?.link ?? null} />
		</form>
		<p class="muted help">
			The writer gets a short summary of each older chapter in place of its text, so requests stay small as the story grows. A chapter without a summary still goes in full. Each summary can be read and corrected on its chapter's page.
		</p>
		<p class="standing" data-summary-standing>{standingLine(standing)}</p>
		{#if live}
			<div class="run-line" data-summary-run>
				<span class="reading">{standing.running ? runningLine(standing.running) : 'Summarising…'}</span>
				<form method="POST" action="?/stopSummaries" use:enhance class="contents">
					<ActionButton label="Stop" busyLabel="Stopping…" variant="destructive" size="sm" />
				</form>
			</div>
		{:else if run.error}
			<p class="error" role="alert">{run.error}</p>
		{:else if standing.available === 'trial'}
			<p class="muted" data-summary-unavailable="trial">Not available on the free trial. <a href="/settings/connections">Add your own API key</a> to use summaries.</p>
		{:else if standing.available === 'no-editor'}
			<p class="muted" data-summary-unavailable="no-editor">Set up the editor in <a href="/settings/editor">Settings › Editor</a> to write summaries.</p>
		{:else if standing.missingAll > 0}
			<form method="POST" action="?/catchUp" use:enhance class="catch-up">
				<ActionButton model variant="outline" size="sm" label="Summarise the rest" busyLabel="Starting…" />
				<span class="muted">{standing.missingAll === 1 ? '1 chapter has no summary yet.' : `${standing.missingAll} chapters have no summary yet.`}</span>
			</form>
		{/if}
		<ErrorSlot error={runRefusal?.error ?? null} link={runRefusal?.link ?? null} />
	</Card.Content>
</Card.Root>

<style>
	.options {
		display: grid;
		gap: 0.6rem;
	}
	.switch-row,
	.full-row {
		display: inline-flex;
		align-items: center;
		gap: 0.6rem;
	}
	.switch-row {
		cursor: pointer;
	}
	.full-input {
		width: 4.5rem;
		padding: 0.25rem 0.5rem;
		border: 1px solid var(--input);
		border-radius: var(--radius);
		background: var(--background);
	}
	.full-input:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 1px;
	}
	.full-input[aria-invalid='true'] {
		border-color: var(--save-failed);
	}
	.help,
	.standing {
		margin: 0;
	}
	.standing {
		font-weight: 500;
	}
	.run-line,
	.catch-up {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		flex-wrap: wrap;
	}
	.reading {
		color: var(--muted-foreground);
		font-style: italic;
	}
	.error {
		margin: 0;
		color: var(--save-failed);
	}
</style>
