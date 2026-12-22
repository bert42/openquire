<script lang="ts">
	import { mapTitle } from '#lib/text/story-map';
	import type { MapChapter } from '#lib/server/data';

	/** The card shown over a chapter a reader points at or focuses on the map. */
	let { chapter }: { chapter: MapChapter | null } = $props();
</script>

{#if chapter}
	<div class="map-card" data-map-card role="tooltip">
		{#if chapter.facts}
			<div class="meta">{[`Chapter ${chapter.number}`, chapter.facts.place, `tension ${chapter.facts.tension}/10`].filter((part) => part !== '').join(' · ')}</div>
			<div class="title">{mapTitle(chapter.title, chapter.number)}</div>
			{#if chapter.facts.event.trim() !== ''}<div class="event">{chapter.facts.event}</div>{/if}
			{#if chapter.facts.people.length > 0}<div class="with">With: {chapter.facts.people.join(', ')}</div>{/if}
		{:else}
			<div class="meta">Chapter {chapter.number} · Not read yet</div>
			<div class="title">{mapTitle(chapter.title, chapter.number)}</div>
		{/if}
	</div>
{/if}

<style>
	.map-card {
		pointer-events: none;
		max-width: 19rem;
		padding: 0.65rem 0.8rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--popover);
		color: var(--popover-foreground);
		box-shadow: 0 8px 30px rgb(0 0 0 / 0.25);
		font-family: var(--font-ui);
		font-size: 0.8125rem;
		line-height: 1.45;
	}
	.meta,
	.with {
		color: var(--muted-foreground);
		font-size: 0.75rem;
	}
	.title {
		margin-top: 0.15rem;
		font-family: var(--font-story);
		font-size: 1rem;
		font-weight: 600;
	}
	.event {
		margin-top: 0.15rem;
	}
	.with {
		margin-top: 0.25rem;
	}
</style>
