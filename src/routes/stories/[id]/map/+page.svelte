<script lang="ts">
	import Shell from '#lib/components/Shell.svelte';
	import StoryRail from '#lib/components/stories/StoryRail.svelte';
	import MapStatus from '#lib/components/storymap/MapStatus.svelte';
	import Journey from '#lib/components/storymap/Journey.svelte';
	import Constellation from '#lib/components/storymap/Constellation.svelte';
	import Circle from '#lib/components/storymap/Circle.svelte';
	import type { PageProps } from './$types';

	/**
	 * A story's map page: the standing line and the Draw/Update the map button, then three drawings of the same facts
	 * under each other: the Journey (tension curve), the Constellation (night-sky star map) and the Circle (who stands
	 * around the central character).
	 */
	let { data, form }: PageProps = $props();

	const empty = $derived(data.standing.read === 0 && data.standing.running === null);
</script>

<svelte:head><title>Map · {data.story.title} · OpenQuire</title></svelte:head>

<Shell section="stories" story={data.story} page="Map">
	{#snippet rail()}<StoryRail storyId={data.story.id} current="map" />{/snippet}
	{#snippet center()}
		<div class="grid gap-4" data-block="story-map">
			<div class="page-head">
				<h1>Map</h1>
			</div>
			<MapStatus standing={data.standing} {form} />
			{#if empty}
				<p class="muted empty-state" data-map-empty>
					The editor reads each chapter once and notes its tension, mood, place, key event and who was there. Nothing is sent until you press the button.
				</p>
			{:else if data.chapters.length > 0}
				{#if data.always.length > 0}
					<p class="muted always-line" data-map-always>In every chapter: {data.always.join(', ')}.</p>
				{/if}
				<section class="drawing" aria-labelledby="map-journey">
					<h2 id="map-journey">Journey</h2>
					<Journey chapters={data.chapters} themes={data.themes} always={data.always} />
				</section>
				<section class="drawing" aria-labelledby="map-sky">
					<h2 id="map-sky">Constellation</h2>
					<Constellation chapters={data.chapters} themes={data.themes} always={data.always} />
				</section>
				<section class="drawing" aria-labelledby="map-circle">
					<h2 id="map-circle">Circle</h2>
					{#if data.circle && data.circle.people.length > 0}
						<Circle circle={data.circle} />
					{:else}
						<p class="muted empty-state" data-circle-empty>Nobody else is named in the chapters read so far, so there is no circle to draw yet.</p>
					{/if}
				</section>
			{/if}
		</div>
	{/snippet}
</Shell>

<style>
	.drawing {
		display: grid;
		gap: 0.5rem;
		margin-top: 0.5rem;
	}
	.drawing h2 {
		margin: 0;
		font-family: var(--font-story);
		font-size: 1.1rem;
		font-weight: 600;
	}
	.always-line {
		margin: 0;
		font-size: 0.85rem;
	}
	.empty-state {
		margin: 0;
		max-width: 42rem;
		font-size: 0.95rem;
		line-height: 1.5;
	}
</style>
