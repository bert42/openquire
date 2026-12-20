<script lang="ts">
	import { enhance, type ActionResult } from '$app/forms';
	import { submitting } from '#lib/client/results.svelte';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import type { RefusalView } from '#lib/results/scopes';
	import type { CastPersonView } from '#lib/server/data';

	type Props = {
		/** The proposed person (data.castSuggestions.state().people). */
		person: CastPersonView;
		/** The story, for the link to the member once added. */
		storyId: number;
		/** The refusal of this card's last action. */
		refusal?: RefusalView | null;
		/** The run is still live, or the page is re-reading it. */
		disabled?: boolean;
		/** Called after an Add's result was applied (the page re-read). */
		afterAdd?: (result: ActionResult) => void;
	};

	/**
	 * One person the editor found in the chapters who is not in the cast. Someone new shows the drafted sheet (only the
	 * fields the chapters gave something for) with Add to cast, which creates the library character; a name the library
	 * already has offers that character instead and shows only the drafted "In this story". Skip drops the card. An added
	 * or skipped one is collapsed to a line.
	 */
	let { person, storyId, refusal = null, disabled = false, afterAdd }: Props = $props();

	const pending = $derived(person.state === 'pending');
	const existing = $derived(person.existing);
	/** The drafted texts shown: a library character's sheet is hers already, so only where she stands in this story. */
	const fields = $derived(
		(existing
			? [{ label: 'In this story', text: person.story }]
			: [
					{ label: 'Personality', text: person.personality },
					{ label: 'Looks', text: person.looks },
					{ label: 'Voice', text: person.voice },
					{ label: 'In this story', text: person.story },
				]
		).filter((f) => f.text !== ''),
	);
	const addLabel = $derived(existing ? `Add ${existing.name} from your library` : 'Add to cast');
	const addSubmit = submitting({ after: (result) => afterAdd?.(result) });
	const skipSubmit = submitting();
</script>

<article class="person-card" data-person-card={person.id} data-state={person.state} inert={disabled || undefined}>
	<header class="pc-head">
		<span class="pc-name font-story">{person.name}</span>
		<span class="pc-kind">{existing ? 'In your library' : 'New character'}</span>
	</header>
	{#if pending}
		{#if existing?.inCast}
			<p class="pc-note">{existing.name} is in the cast already.</p>
		{:else}
			{#if fields.length === 0 && !existing}
				<p class="pc-note">The chapters say too little for a sheet; the character starts with a name only.</p>
			{/if}
			<dl class="pc-fields">
				{#each fields as f (f.label)}
					<div>
						<dt>{f.label}</dt>
						<dd class="story-text">{f.text}</dd>
					</div>
				{/each}
			</dl>
		{/if}
		{#if person.reason || person.chapter !== null}
			<p class="pc-reason">
				{person.reason}
				{#if person.chapter !== null}<span class="pc-chapter">chapter {person.chapter}</span>{/if}
			</p>
		{/if}
		<div class="pc-actions">
			{#if !existing?.inCast}
				<form method="post" action="?/addPerson" use:enhance={addSubmit} class="contents">
					<input type="hidden" name="person" value={person.id} />
					<ActionButton label={addLabel} busyLabel="Adding…" size="sm" />
				</form>
			{/if}
			<form method="post" action="?/skipPerson" use:enhance={skipSubmit} class="contents">
				<input type="hidden" name="person" value={person.id} />
				<ActionButton label="Skip" busyLabel="Skipping…" variant="ghost" size="sm" />
			</form>
		</div>
	{:else if person.state === 'added'}
		<p class="pc-done">
			<span class="pc-added">✓ added</span>
			{#if person.characterId !== null}
				<a href="/stories/{storyId}/cast?member={person.characterId}">show in the cast</a>
				<a href="/characters/{person.characterId}">open the sheet</a>
			{/if}
		</p>
	{:else}
		<p class="pc-done">skipped</p>
	{/if}
	<ErrorSlot error={refusal?.error} link={refusal?.link} />
</article>

<style>
	.person-card {
		padding: 0.7rem 0.85rem 0.6rem;
		border: 1px solid var(--border);
		border-radius: calc(var(--radius) - 2px);
		background: var(--card);
		font-size: 0.875rem;
		line-height: 1.45;
	}
	.person-card[data-state='added'],
	.person-card[data-state='skipped'] {
		padding-block: 0.45rem;
		background: transparent;
	}
	.person-card[inert] {
		opacity: 0.45;
	}
	.pc-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.2rem 0.6rem;
	}
	.pc-name {
		font-size: 1.05rem;
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	.pc-kind {
		color: var(--muted-foreground);
		font-size: 0.68rem;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}
	.pc-fields {
		display: grid;
		gap: 0.45rem;
		margin: 0.45rem 0 0;
	}
	.pc-fields dt {
		font-size: 0.8rem;
		font-weight: 600;
	}
	.pc-fields dd {
		margin: 0;
		font-size: 0.95rem;
		line-height: 1.55;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.pc-note {
		margin: 0.35rem 0 0;
		color: var(--muted-foreground);
		font-size: 0.8rem;
		font-style: italic;
	}
	.pc-reason {
		margin: 0.4rem 0 0;
		color: color-mix(in srgb, var(--foreground) 80%, var(--muted-foreground));
		font-size: 0.85rem;
		overflow-wrap: anywhere;
	}
	.pc-chapter {
		margin-left: 0.4rem;
		color: var(--muted-foreground);
		font-size: 0.78rem;
	}
	.pc-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem;
		margin: 0.4rem 0 0 -0.4rem;
	}
	.pc-done {
		display: flex;
		flex-wrap: wrap;
		gap: 0.2rem 0.75rem;
		margin: 0.15rem 0 0;
		color: var(--muted-foreground);
		font-size: 0.78rem;
	}
	.pc-done a {
		text-decoration: underline;
	}
	.pc-added {
		color: var(--save-saved);
		font-weight: 600;
	}
	.person-card :global(.error-slot) {
		margin-top: 0.35rem;
		font-size: 0.8rem;
	}
</style>
