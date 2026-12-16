<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import { Button } from '#lib/components/ui/button/index';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import type { DraftView, FieldProposal } from '#lib/server/data';

	/** Asked before starting another expansion while one is open. */
	const AGAIN_CONFIRM = 'Start another expansion? The open proposal will be replaced.';
	const LABELS: Record<FieldProposal['field'], string> = { tags: 'Tags', personality: 'Personality', looks: 'Looks', voice: 'Voice' };

	/**
	 * The expansion of an existing sheet: the note box that starts a run, its state, and each proposed field beside what
	 * the sheet holds now, with Use or Keep mine. The sheet's own fields stay editable below; the comparison is as of
	 * the page load.
	 */
	let {
		expansion,
		configured,
		error = null,
		note = $bindable(''),
		live = false,
		lost = null,
	}: {
		expansion: { draft: DraftView; fields: FieldProposal[] } | null;
		configured: boolean;
		error?: string | null;
		note?: string;
		live?: boolean;
		/** The lost-connection sentence while the run is still live on the server but the page gave up following it. */
		lost?: string | null;
	} = $props();

	const draft = $derived(expansion?.draft ?? null);
	const fields = $derived(expansion?.fields ?? []);
	/** A run is going on, unless the page gave up following it. */
	const running = $derived(live || (draft?.status === 'running' && lost === null));
	let open = $state(false);

	/** A refusal stays on this page: SvelteKit would otherwise navigate to the action's own path. */
	const stayOnFailure: SubmitFunction = () => async ({ result, update }) => {
		if (result.type === 'failure') await update({ navigate: false });
		else await update();
	};

	let lastDraftId = untrack(() => draft?.id ?? null);
	$effect(() => {
		const id = draft?.id ?? null;
		if (id === null || id === lastDraftId) return;
		lastDraftId = id;
		note = '';
		open = true;
	});
	$effect(() => {
		if (draft !== null) open = true;
	});
</script>

<section class="expand grid gap-3" data-block="expansion" data-expansion-status={running ? 'running' : (draft?.status ?? 'closed')}>
	{#if !open}
		<div class="expand-start">
			<Button variant="outline" type="button" disabled={!configured} onclick={() => (open = true)}>
				<Sparkles class="size-[0.9em]" aria-hidden="true" />
				Expand with the writer
			</Button>
			{#if !configured}
				<p class="muted text-sm">Set a connection and model for the writer in <a href="/settings/writer">Settings</a> first.</p>
			{/if}
		</div>
	{:else}
		<form method="POST" action="?/expand" use:enhance={stayOnFailure} class="expand-form grid gap-2">
			<label for="expand-note" class="text-sm font-medium">What should change or be added? (optional)</label>
			<textarea id="expand-note" name="note" bind:value={note} rows={3} class="expand-note" placeholder="Give her a habit, a fear, a way of speaking…"></textarea>
			<div class="expand-actions">
				<ActionButton
					model
					label="Expand with the writer"
					busyLabel="Expanding…"
					disabled={!configured}
					confirm={draft === null ? undefined : AGAIN_CONFIRM}
				/>
				{#if !configured}
					<span class="muted text-sm">Set a connection and model for the writer in <a href="/settings/writer">Settings</a> first.</span>
				{/if}
			</div>
		</form>
		{#if error}<p class="error" data-expansion-error>{error}</p>{/if}
	{/if}

	{#if draft !== null}
		{#if running}
			<div class="expand-running" role="status">
				<span>The writer is expanding the sheet…</span>
				<form method="POST" action="?/stopExpansion" use:enhance={stayOnFailure}>
					<input type="hidden" name="draftId" value={draft.id} />
					<ActionButton variant="outline" size="sm" label="Stop" busyLabel="Stopping…" />
				</form>
			</div>
		{:else}
			{#if draft.status === 'ready'}
				{#if fields.length === 0}
					<p class="expand-empty">The writer had nothing to add.</p>
				{:else}
					<form method="POST" action="?/applyExpansion" use:enhance={stayOnFailure} class="grid gap-3">
						<input type="hidden" name="draftId" value={draft.id} />
						{#each fields as field (field.field)}
							<fieldset class="proposal" data-proposal={field.field}>
								<legend>{LABELS[field.field]}</legend>
								{#if field.fills}<p class="muted text-sm">Fills an empty field.</p>{/if}
								<div class="compare">
									<div>
										<span class="compare-label muted">Now</span>
										<p class="compare-text">{field.current}</p>
									</div>
									<div>
										<span class="compare-label muted">Proposed</span>
										<p class="compare-text">{field.proposed}</p>
									</div>
								</div>
								<div class="choices">
									<label><input type="radio" name={`use-${field.field}`} value="keep" checked={!field.fills} /> Keep mine</label>
									<label><input type="radio" name={`use-${field.field}`} value="use" checked={field.fills} /> Use</label>
								</div>
							</fieldset>
						{/each}
						<div class="expand-actions">
							<ActionButton label="Apply" busyLabel="Applying…" />
						</div>
					</form>
				{/if}
			{:else if draft.status === 'unreadable'}
				<p class="muted text-sm">The reply could not be read as a sheet.</p>
			{:else if draft.status === 'failed'}
				<p class="error">{draft.error ?? 'The writer failed.'}</p>
			{:else if draft.status === 'stopped'}
				<p class="muted text-sm">Stopped.</p>
			{:else if lost}
				<p class="error" role="alert" data-expansion-lost>{lost}</p>
			{/if}

			{#if draft.status !== 'ready' && draft.reply !== ''}
				<pre class="expand-raw" data-expansion-raw>{draft.reply}</pre>
			{/if}

			{#if draft.reasoning !== ''}
				<details class="expand-reasoning">
					<summary>How the writer read it</summary>
					<pre>{draft.reasoning}</pre>
				</details>
			{/if}

			{#if draft.status !== 'ready' || fields.length === 0}
				<form method="POST" action="?/discardExpansion" use:enhance={stayOnFailure}>
					<input type="hidden" name="draftId" value={draft.id} />
					<ActionButton variant="outline" size="sm" label="Discard" busyLabel="Discarding…" />
				</form>
			{:else}
				<form method="POST" action="?/discardExpansion" use:enhance={stayOnFailure}>
					<input type="hidden" name="draftId" value={draft.id} />
					<ActionButton variant="ghost" size="sm" label="Discard" busyLabel="Discarding…" />
				</form>
			{/if}
		{/if}
	{/if}
</section>

<style>
	.expand {
		padding: 0.9rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--card);
	}
	.expand-start {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem;
		align-items: center;
	}
	.expand-note {
		width: 100%;
		padding: 0.5rem 0.6rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--background);
		font: inherit;
	}
	.expand-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem;
		align-items: center;
	}
	.expand-running {
		display: flex;
		flex-wrap: wrap;
		gap: 0.8rem;
		align-items: center;
		font-size: 0.9rem;
	}
	.proposal {
		display: grid;
		gap: 0.4rem;
		padding: 0.7rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
	}
	.proposal legend {
		padding: 0 0.3rem;
		font-size: 0.9rem;
		font-weight: 600;
	}
	.compare {
		display: grid;
		gap: 0.6rem;
		grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
	}
	.compare-label {
		font-size: 0.75rem;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.compare-text {
		font-size: 0.9rem;
		white-space: pre-wrap;
	}
	.choices {
		display: flex;
		gap: 1.2rem;
		font-size: 0.9rem;
	}
	.expand-empty {
		font-size: 0.9rem;
	}
	.expand-raw,
	.expand-reasoning pre {
		max-height: 16rem;
		overflow: auto;
		white-space: pre-wrap;
		font-size: 0.8rem;
	}
	.expand-reasoning summary {
		cursor: pointer;
		font-size: 0.85rem;
	}
	.error {
		font-size: 0.875rem;
		color: var(--destructive);
	}
</style>
