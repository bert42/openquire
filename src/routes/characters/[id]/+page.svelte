<script lang="ts">
	import { untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import Shell from '#lib/components/Shell.svelte';
	import * as Card from '#lib/components/ui/card/index';
	import CharacterSheet from '#lib/components/characters/CharacterSheet.svelte';
	import AddedCallout from '#lib/components/characters/AddedCallout.svelte';
	import ExpansionPanel from '#lib/components/characters/ExpansionPanel.svelte';
	import PictureEditor from '#lib/components/characters/PictureEditor.svelte';
	import PictureMaker from '#lib/components/characters/PictureMaker.svelte';
	import Gallery from '#lib/components/characters/Gallery.svelte';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import { enhance } from '$app/forms';
	import { createFollower } from '#lib/client/follower.svelte';
	import { refusalIn, type CharacterScope } from '#lib/results/scopes';
	import type { PageProps } from './$types';

	/** One character's sheet: picture, the writer's expansion, autosaving fields with tags and Export card, the stories used in, and Delete at the bottom. */
	let { data, form }: PageProps = $props();

	let note = $state('');
	/** The confirmation of a character just created or imported; it stays until dismissed. */
	let showAdded = $state(untrack(() => data.added));
	/** A gallery refusal beside the picture, kept here so it survives the picture card's re-key after an upload. */
	let pictureWarning = $state<string | null>(null);
	const draft = $derived(data.expansion?.draft ?? null);
	/** A running expansion (just started, or found by a reload) is followed to its end; then the sheet is re-read, so the proposals or its failure show. */
	const expansion = createFollower({
		stored: () => (draft?.generationId == null ? null : { id: draft.generationId, live: draft.status === 'running' }),
		refresh: () => invalidateAll(),
	});
	/** A refusal of the picture's forms shows with the picture; any other (the expansion's) with the expansion. */
	const pictureError = $derived(refusalIn<CharacterScope>(form, 'picture')?.error ?? null);
	const expandError = $derived(pictureError === null && typeof form?.error === 'string' ? form.error : null);
	/** Delete's confirm names the stories the character is in. */
	const deleteConfirm = $derived(
		data.character.stories.length === 0
			? `Delete ${data.character.name}?`
			: `Delete ${data.character.name}? In: ${data.character.stories.map((s) => s.title).join(', ')}. The character is removed from those stories; chapters already written stay as they are.`,
	);

</script>

<svelte:head><title>{data.character.name} · OpenQuire</title></svelte:head>

<Shell section="characters" page={data.character.name}>
	{#snippet left()}
		<a class="back-link" href="/characters">← Characters</a>
	{/snippet}
	{#snippet center()}
		<div class="mx-auto grid max-w-2xl gap-4">
			<h1 class="font-story text-2xl font-semibold" data-sheet-name>{data.character.name}</h1>
			{#if showAdded}
				<AddedCallout id={data.character.id} name={data.character.name} anotherHref="/characters" ondismiss={() => (showAdded = false)} />
			{/if}
			{#if data.dropped}
				<p class="dropped-prompt" role="status">This card had its own system prompt. It was not imported: the writer's prompt belongs to the story now.</p>
			{/if}
			<Card.Root size="sm" data-block="picture-card">
				<Card.Content>
					<div class="picture-card-body">
						{#key data.character.pictureVersion}
							<PictureEditor character={data.character} bind:warning={pictureWarning} />
						{/key}
						<PictureMaker character={data.character} pictures={data.pictures} error={pictureError} />
					</div>
				</Card.Content>
			</Card.Root>
			<Gallery character={data.character} items={data.gallery} />
			<ExpansionPanel expansion={data.expansion} configured={data.configured} error={expandError} bind:note live={expansion.live} lost={expansion.error} />
			<Card.Root size="sm">
				<Card.Content><CharacterSheet character={data.character} tags={data.character.tags} suggestions={data.suggestions} /></Card.Content>
			</Card.Root>
			<section class="grid gap-2" data-block="used-in">
				<h2 class="text-sm font-medium">Plays in</h2>
				{#if data.character.stories.length === 0}
					<p class="muted text-sm">Not in any story yet.</p>
				{:else}
					<ul class="used-list">
						{#each data.character.stories as story (story.id)}<li><a href="/stories/{story.id}">{story.title}</a></li>{/each}
					</ul>
				{/if}
			</section>
			<form method="POST" action="?/delete" use:enhance class="delete-character" data-block="delete-character">
				<ActionButton variant="destructive" label="Delete character" busyLabel="Deleting…" confirm={deleteConfirm} />
			</form>
		</div>
	{/snippet}
</Shell>

<style>
	.back-link {
		font-size: 0.9rem;
		color: var(--muted-foreground);
	}
	.dropped-prompt {
		padding: 0.5rem 0.7rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--muted);
		font-size: 0.875rem;
	}
	.delete-character {
		margin-top: 1.5rem;
		padding-top: 1.25rem;
		border-top: 1px solid var(--border);
	}
	.used-list {
		display: grid;
		gap: 0.25rem;
		font-size: 0.9rem;
	}
	.used-list a {
		color: var(--brand);
		text-decoration: underline;
	}
	.picture-card-body {
		display: grid;
		gap: 1rem;
		align-items: start;
	}
	@media (min-width: 36rem) {
		.picture-card-body {
			grid-template-columns: auto 1fr;
		}
	}
</style>
