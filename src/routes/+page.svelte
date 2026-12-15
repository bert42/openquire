<script lang="ts">
	import Shell from '#lib/components/Shell.svelte';
	import GettingStarted from '#lib/components/guide/GettingStarted.svelte';
	import StoryCard from '#lib/components/stories/StoryCard.svelte';
	import type { PageProps } from './$types';

	/** The Stories page: the Getting started card, then a card per story, then the New story card; a welcome line when there are none. */
	let { data }: PageProps = $props();
</script>

<svelte:head><title>Stories · OpenQuire</title></svelte:head>

<Shell section="stories">
	{#snippet center()}
		<section class="stories-page mx-auto grid max-w-5xl gap-4">
			<GettingStarted progress={data.guide} />
			{#if data.cards.length === 0}
				<p class="muted">No stories yet. Start the first one.</p>
			{/if}
			<div class="stories-grid">
				{#each data.cards as card (card.id)}<StoryCard {card} />{/each}
				<a class="new-story-card" href="/stories/new">
					<span class="new-story-plus" aria-hidden="true">+</span>
					<span>New story</span>
				</a>
				<a class="characters-card" href="/characters">
					<span class="characters-card-title font-story">Characters</span>
					<span class="muted text-sm">the people your stories share</span>
				</a>
			</div>
		</section>
	{/snippet}
</Shell>

<style>
	.stories-grid {
		display: grid;
		gap: 1rem;
		grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
	}
	.new-story-card {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 0.35rem;
		min-height: 9.5rem;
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
		min-height: 9.5rem;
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
