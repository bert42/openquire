<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import Shell from '#lib/components/Shell.svelte';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import { createGenerationStream } from '#lib/client/stream.svelte';
	import type { DraftView } from '#lib/server/data';
	import type { PageProps } from './$types';

	/** Asked before Draft again once the author has changed a proposed field. */
	const AGAIN_CONFIRM = 'Draft again? What you changed in the proposed fields will be replaced.';

	type Fail = { error?: string; scope?: string; name?: string; description?: string };
	type SheetFields = { name: string; tags: string; personality: string; looks: string; voice: string };

	/**
	 * Drafting a character: the description box that starts a run, and, with a draft, the run's state and the proposed
	 * sheet as ordinary fields posted with Create. Nothing enters the library before Create.
	 */
	let { data, form }: PageProps = $props();

	const failed = $derived((form ?? null) as Fail | null);
	const draft = $derived(data.draft);
	const configured = $derived(data.configured);

	/** The description typed on the page with no draft, kept on a refusal. */
	let freshDescription = $state('');
	/** The name typed into the blank sheet form, kept on a refusal. */
	let blankName = $state('');
	/** The description above a draft's proposal, editable for Draft again. */
	let description = $state('');
	let name = $state('');
	let tags = $state('');
	let personality = $state('');
	let looks = $state('');
	let voice = $state('');
	/** The draft state the fields were last seeded from. */
	let seeded = $state<string | null>(null);

	const stream = createGenerationStream();
	let followed = $state<number | null>(null);
	let refreshing = $state(false);
	const live = $derived(draft?.status === 'running' || stream.live || refreshing);

	/**
	 * A refusal stays on the draft it belongs to: SvelteKit would otherwise navigate to the action's own path and drop
	 * the draft id from the query.
	 */
	const stayOnFailure: SubmitFunction = () => async ({ result, update }) => {
		if (result.type === 'failure') await update({ navigate: false });
		else await update();
	};

	const proposal = $derived(draft?.proposal ?? null);
	/** Any proposed field differs from the proposal it came from. */
	const dirty = $derived.by(() => {
		const p = proposal;
		if (!p) return false;
		return (
			name.trim() !== p.name.trim() ||
			tags.trim() !== p.tags.join(', ').trim() ||
			personality.trim() !== p.personality.trim() ||
			looks.trim() !== p.looks.trim() ||
			voice.trim() !== p.voice.trim()
		);
	});

	/** Keeps the blank form's name when its create is refused. */
	$effect(() => {
		const f = failed;
		if (f?.scope === 'create' && typeof f.name === 'string') blankName = f.name;
	});

	/**
	 * Seeds the draft's fields whenever its identity or state changes (a reload, the run ending, Draft again starting).
	 * An unchanged state keeps what the author typed, so a refused Create leaves the edits in place.
	 */
	$effect(() => {
		const d = draft;
		if (!d) return;
		const signature = `${d.id}:${d.generationId}:${d.status}:${d.proposal === null ? 'n' : 'p'}`;
		if (seeded === signature) return;
		untrack(() => {
			seeded = signature;
			description = d.description;
			const p = d.proposal;
			name = p?.name ?? '';
			tags = p?.tags.join(', ') ?? '';
			personality = p?.personality ?? '';
			looks = p?.looks ?? '';
			voice = p?.voice ?? '';
		});
	});

	/** The run ended: re-read the draft so the page shows its outcome. */
	async function ended(): Promise<void> {
		refreshing = true;
		try {
			await invalidateAll();
		} finally {
			refreshing = false;
		}
	}

	// A running draft (just started, or found by a reload) is followed to its end.
	$effect(() => {
		const generationId = draft?.status === 'running' ? draft.generationId : null;
		if (generationId === null || followed === generationId) return;
		untrack(() => {
			followed = generationId;
			stream.attach(generationId, () => void ended());
		});
	});

	onDestroy(() => stream.detach());

	/** The field values a refused Create sent back, so they can be fixed and posted again. */
	const createFields = $derived(failed?.scope === 'create' ? failed : null);
</script>

<svelte:head><title>New character · OpenQuire</title></svelte:head>

{#snippet descriptionForm(d: DraftView)}
	<form method="POST" action="?/again" use:enhance={stayOnFailure} class="builder-description-form">
		<input type="hidden" name="draftId" value={d.id} />
		<label for="builder-description">Describe them in a couple of sentences</label>
		<textarea id="builder-description" name="description" bind:value={description} rows="3"></textarea>
		<div class="builder-actions">
			<ActionButton label="Draft again" busyLabel="Drafting…" model disabled={!configured} confirm={dirty ? AGAIN_CONFIRM : undefined} />
			{#if !configured}<a class="builder-settings-link" href="/settings/writer">open the writer settings</a>{/if}
		</div>
		{#if failed?.scope === 'again'}<p class="builder-error" role="alert">{failed.error}</p>{/if}
	</form>
{/snippet}

{#snippet discardForm(d: DraftView)}
	<form method="POST" action="?/discard" use:enhance={stayOnFailure} class="contents">
		<input type="hidden" name="draftId" value={d.id} />
		<ActionButton label="Discard" busyLabel="Discarding…" variant="ghost" />
	</form>
{/snippet}

<Shell section="characters">
	{#snippet center()}
		<div class="builder-page mx-auto grid max-w-2xl gap-4" data-block="builder" data-draft-status={draft?.status ?? 'none'}>
			<h1 class="font-story text-2xl font-semibold">New character</h1>

			{#if draft}
				{#if draft.status === 'running'}
					<div class="builder-run" data-run-status="drafting">
						<p class="builder-running">Drafting the sheet…</p>
						<form method="POST" action="?/stop" use:enhance={stayOnFailure} class="contents">
							<input type="hidden" name="draftId" value={draft.id} />
							<ActionButton label="Stop" busyLabel="Stopping…" variant="destructive" size="sm" disabled={!live} />
						</form>
					</div>
					<p class="builder-description-text">{description}</p>
				{:else}
					{@render descriptionForm(draft)}

					{#if draft.status === 'ready' && draft.proposal}
						<form method="POST" action="?/create" use:enhance={stayOnFailure} class="builder-fields">
							<input type="hidden" name="draftId" value={draft.id} />
							<div class="builder-field">
								<label for="builder-name">Name</label>
								<input id="builder-name" name="name" bind:value={name} required />
							</div>
							<div class="builder-field">
								<label for="builder-tags">Tags</label>
								<input id="builder-tags" name="tags" bind:value={tags} />
								<p class="builder-hint muted">Separated by commas.</p>
							</div>
							<div class="builder-field">
								<label for="builder-personality">Personality</label>
								<textarea id="builder-personality" name="personality" bind:value={personality} rows="9"></textarea>
							</div>
							<div class="builder-field">
								<label for="builder-looks">Looks</label>
								<textarea id="builder-looks" name="looks" bind:value={looks} rows="6"></textarea>
							</div>
							<div class="builder-field">
								<label for="builder-voice">Voice</label>
								<textarea id="builder-voice" name="voice" bind:value={voice} rows="5"></textarea>
							</div>
							<div class="builder-actions">
								<ActionButton label="Create character" busyLabel="Creating…" />
							</div>
							{#if createFields}<p class="builder-error" role="alert">{createFields.error}</p>{/if}
						</form>
						<div class="builder-actions">{@render discardForm(draft)}</div>
					{:else if draft.status === 'unreadable'}
						<p class="builder-reason" role="alert">The writer's reply could not be read as a sheet.</p>
						{#if draft.reply}<pre class="builder-raw" id="builder-raw">{draft.reply}</pre>{/if}
						<div class="builder-actions">{@render discardForm(draft)}</div>
					{:else if draft.status === 'failed'}
						<p class="builder-error" role="alert">{draft.error ?? 'The writer failed.'}</p>
						{#if draft.reply}
							<details class="builder-raw-details">
								<summary>The raw reply</summary>
								<pre id="builder-raw">{draft.reply}</pre>
							</details>
						{/if}
						<div class="builder-actions">{@render discardForm(draft)}</div>
					{:else if draft.status === 'stopped'}
						<p class="builder-stopped">Stopped.</p>
						{#if draft.reply}
							<details class="builder-raw-details">
								<summary>The raw reply</summary>
								<pre id="builder-raw">{draft.reply}</pre>
							</details>
						{/if}
						<div class="builder-actions">{@render discardForm(draft)}</div>
					{/if}
					{#if draft.reasoning.trim()}
						<details class="builder-reasoning" id="builder-reasoning">
							<summary>How the writer read it</summary>
							<pre>{draft.reasoning}</pre>
						</details>
					{/if}
				{/if}
			{:else}
				<form method="POST" action="?/draft" use:enhance={stayOnFailure} class="builder-description-form">
					<label for="builder-description">Describe them in a couple of sentences</label>
					<textarea id="builder-description" name="description" bind:value={freshDescription} rows="3" placeholder="A retired lighthouse keeper, gruff, secretly writes poems, afraid of the mainland."></textarea>
					<div class="builder-actions">
						<ActionButton label="Draft the sheet" busyLabel="Starting…" model disabled={!configured} />
						<a class="builder-blank-link" href="/characters/new?blank=1">or start with a blank sheet</a>
					</div>
					{#if !configured}
						<p class="builder-missing">No writer connection and model are set. <a href="/settings/writer">open the writer settings</a></p>
					{/if}
					{#if failed?.scope === 'draft'}<p class="builder-error" role="alert">{failed.error}</p>{/if}
				</form>

				{#if data.blank}
					<form method="POST" action="?/create" use:enhance={stayOnFailure} class="builder-blank">
						<label for="builder-blank-name">New character name</label>
						<div class="builder-blank-row">
							<input id="builder-blank-name" name="name" bind:value={blankName} required />
							<ActionButton label="Create" busyLabel="Creating…" />
						</div>
						{#if failed?.scope === 'create'}<p class="new-character-error" role="alert">{failed.error}</p>{/if}
					</form>
				{/if}
			{/if}
		</div>
	{/snippet}
</Shell>

<style>
	.builder-page {
		padding-bottom: 2rem;
	}
	.builder-description-form,
	.builder-fields,
	.builder-blank {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}
	.builder-description-form label,
	.builder-field label,
	.builder-blank label {
		font-size: 0.85rem;
		font-weight: 600;
	}
	.builder-description-form textarea,
	.builder-field input,
	.builder-field textarea,
	.builder-blank input {
		width: 100%;
		padding: 0.45rem 0.55rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--background);
		font: inherit;
	}
	.builder-field {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
	}
	.builder-hint {
		font-size: 0.75rem;
	}
	.builder-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.75rem;
	}
	.builder-blank-link,
	.builder-settings-link,
	.builder-missing a {
		color: var(--brand);
		text-decoration: underline;
		font-size: 0.9rem;
	}
	.builder-missing {
		font-size: 0.85rem;
		color: var(--muted-foreground);
	}
	.builder-blank-row {
		display: flex;
		gap: 0.5rem;
	}
	.builder-blank-row input {
		flex: 1;
		min-width: 0;
	}
	.builder-run {
		display: flex;
		align-items: center;
		gap: 0.75rem;
	}
	.builder-running {
		margin: 0;
		color: var(--muted-foreground);
		font-style: italic;
	}
	.builder-description-text {
		color: var(--muted-foreground);
		white-space: pre-wrap;
	}
	.builder-error,
	.new-character-error {
		color: var(--save-failed);
		font-size: 0.85rem;
	}
	.builder-stopped {
		color: var(--muted-foreground);
		font-style: italic;
	}
	.builder-raw,
	.builder-reasoning pre,
	.builder-raw-details pre {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font-size: 0.8rem;
		background: var(--muted);
		padding: 0.5rem;
		border-radius: var(--radius);
	}
	.builder-reasoning summary,
	.builder-raw-details summary {
		cursor: pointer;
		color: var(--muted-foreground);
		font-size: 0.82rem;
	}
	.builder-reason {
		color: var(--muted-foreground);
		font-size: 0.9rem;
	}
	.contents {
		display: contents;
	}
</style>
