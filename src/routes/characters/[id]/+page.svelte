<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import Shell from '#lib/components/Shell.svelte';
	import * as Card from '#lib/components/ui/card/index';
	import CharacterSheet from '#lib/components/characters/CharacterSheet.svelte';
	import AddedCallout from '#lib/components/characters/AddedCallout.svelte';
	import ExpansionPanel from '#lib/components/characters/ExpansionPanel.svelte';
	import PictureEditor from '#lib/components/characters/PictureEditor.svelte';
	import PictureMaker from '#lib/components/characters/PictureMaker.svelte';
	import { createGenerationStream } from '#lib/client/stream.svelte';
	import type { PageProps } from './$types';

	/** One character's sheet: picture, the writer's expansion, autosaving fields, tags, the stories used in, and Delete. */
	let { data, form }: PageProps = $props();

	const stream = createGenerationStream();
	let followed = $state<number | null>(null);
	let refreshing = $state(false);
	let note = $state('');
	/** The confirmation of a character just created or imported; it stays until dismissed. */
	let showAdded = $state(untrack(() => data.added));
	const draft = $derived(data.expansion?.draft ?? null);
	const live = $derived(draft?.status === 'running' || stream.live || refreshing);
	const expandError = $derived(form?.scope !== 'picture' && typeof form?.error === 'string' ? form.error : null);
	const pictureError = $derived(form?.scope === 'picture' && typeof form.error === 'string' ? form.error : null);

	/** Reloads the sheet once a followed expansion ends, so the proposals or its failure show. */
	async function ended(): Promise<void> {
		refreshing = true;
		try {
			await invalidateAll();
		} finally {
			refreshing = false;
		}
	}

	// A running expansion (just started, or found by a reload) is followed to its end.
	$effect(() => {
		const id = draft?.status === 'running' ? draft.generationId : null;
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
							<PictureEditor character={data.character} />
						{/key}
						<PictureMaker character={data.character} pictures={data.pictures} error={pictureError} />
					</div>
				</Card.Content>
			</Card.Root>
			<ExpansionPanel expansion={data.expansion} configured={data.configured} error={expandError} bind:note {live} />
			<Card.Root size="sm">
				<Card.Content><CharacterSheet character={data.character} tags={data.character.tags} suggestions={data.suggestions} /></Card.Content>
			</Card.Root>
			<section class="grid gap-2" data-block="used-in">
				<h2 class="text-sm font-medium">Used in</h2>
				{#if data.character.stories.length === 0}
					<p class="muted text-sm">Not in any story yet.</p>
				{:else}
					<ul class="used-list">
						{#each data.character.stories as story (story.id)}<li><a href="/stories/{story.id}">{story.title}</a></li>{/each}
					</ul>
				{/if}
			</section>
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
