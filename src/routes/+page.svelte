<script lang="ts">
	import Shell from '#lib/components/Shell.svelte';
	import GettingStarted from '#lib/components/guide/GettingStarted.svelte';
	import StoryCard from '#lib/components/stories/StoryCard.svelte';
	import { applyView, storedView, type StoriesView } from '#lib/client/stories-view';
	import { onMount } from 'svelte';
	import type { PageProps } from './$types';

	/**
	 * The Stories page: the Getting started card, a card per story (newest work first) shown as wide rows or as posters two
	 * to a row (the Rows / Posters switch, remembered in this browser), then one last row with New story and Characters; a
	 * welcome line when there are no stories.
	 */
	let { data }: PageProps = $props();

	/** The view the switch shows as chosen; the layout itself follows `<html data-stories-view>`, set before the first paint. */
	let view = $state<StoriesView>('rows');
	onMount(() => {
		view = storedView();
	});

	/**
	 * Shows the stories as rows or posters and remembers it.
	 * @param next the view to show
	 */
	function show(next: StoriesView): void {
		view = next;
		applyView(next);
	}
</script>

<svelte:head><title>Stories · OpenQuire</title></svelte:head>

<Shell section="stories">
	{#snippet center()}
		<section class="stories-page mx-auto grid max-w-[1500px] gap-4">
			<GettingStarted progress={data.guide} />
			{#if data.cards.length === 0}
				<p class="muted">No stories yet. Start the first one.</p>
			{:else}
				<div class="view-switch" role="group" aria-label="How the stories are shown">
					<button type="button" aria-pressed={view === 'rows'} onclick={() => show('rows')}>Rows</button>
					<button type="button" aria-pressed={view === 'posters'} onclick={() => show('posters')}>Posters</button>
				</div>
			{/if}
			<div class="stories-list">
				{#each data.cards as card (card.id)}<StoryCard {card} />{/each}
				<div class="stories-last">
					<a class="new-story-card" href="/stories/new">
						<span class="new-story-plus" aria-hidden="true">+</span>
						<span>New story</span>
					</a>
					<a class="characters-card" href="/characters">
						<span class="characters-card-title font-story">Characters</span>
						<span class="muted text-sm">the people your stories share</span>
					</a>
				</div>
			</div>
		</section>
	{/snippet}
</Shell>

<style>
	.stories-list {
		display: grid;
		gap: 1rem;
	}
	/* Posters: two to a row once there is room for two; the last row (New story, Characters) keeps the full width. */
	@media (min-width: 56rem) {
		:global(:root[data-stories-view='posters']) .stories-list {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	.stories-last {
		grid-column: 1 / -1;
	}
	.view-switch {
		justify-self: end;
		display: inline-flex;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		overflow: hidden;
	}
	.view-switch button {
		padding: 0.3rem 0.8rem;
		font-size: 0.85rem;
		color: var(--muted-foreground);
		background: transparent;
		cursor: pointer;
	}
	.view-switch button + button {
		border-left: 1px solid var(--border);
	}
	.view-switch button:hover {
		color: var(--foreground);
	}
	.view-switch button[aria-pressed='true'] {
		background: var(--muted);
		color: var(--foreground);
		font-weight: 600;
	}
	.view-switch button:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: -2px;
	}
	/* New story and Characters: one last row, each half the width and about half the height of a story card. */
	.stories-last {
		display: grid;
		gap: 1rem;
		grid-template-columns: 1fr 1fr;
	}
	.new-story-card {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 0.35rem;
		min-height: 5.3rem;
		padding: 1.25rem;
		border: 1px dashed var(--border);
		border-radius: calc(var(--radius) + 2px);
		color: var(--muted-foreground);
		text-decoration: none;
	}
	.new-story-card:hover,
	.new-story-card:focus-visible {
		border-color: var(--brand);
		color: var(--brand);
	}
	.new-story-card:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.new-story-plus {
		font-size: 2rem;
		line-height: 1;
	}
	.characters-card {
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 0.3rem;
		min-height: 5.3rem;
		padding: 1.25rem;
		border: 1px solid var(--border);
		border-radius: calc(var(--radius) + 2px);
		background: var(--card);
		color: inherit;
		text-decoration: none;
	}
	.characters-card:hover,
	.characters-card:focus-visible {
		border-color: var(--brand);
	}
	.characters-card-title {
		font-size: 1.15rem;
		font-weight: 600;
	}
</style>
