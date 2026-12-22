<script lang="ts">
	import { onMount } from 'svelte';
	import Shell from '#lib/components/Shell.svelte';
	import StoryRail from '#lib/components/stories/StoryRail.svelte';
	import MapStatus from '#lib/components/storymap/MapStatus.svelte';
	import Journey from '#lib/components/storymap/Journey.svelte';
	import Constellation from '#lib/components/storymap/Constellation.svelte';
	import Circle from '#lib/components/storymap/Circle.svelte';
	import { applyMapView, readMapView, type MapView } from '#lib/client/map-view';
	import type { PageProps } from './$types';

	/**
	 * A story's map page: the Journey (tension curve) or the Constellation (night-sky star map) or the Circle (who stands around the central character) of the same facts, with
	 * the standing line, the Draw/Update the map button and the themes the editor named.
	 */
	let { data, form }: PageProps = $props();

	let view = $state<MapView>('journey');
	onMount(() => {
		view = readMapView();
	});

	/**
	 * Shows a view of the map and remembers it in this browser.
	 * @param next the view to show
	 */
	function show(next: MapView): void {
		view = next;
		applyMapView(next);
	}

	const empty = $derived(data.standing.read === 0 && data.standing.running === null);
</script>

<svelte:head><title>Map · {data.story.title} · OpenQuire</title></svelte:head>

<Shell section="stories" story={data.story} page="Map">
	{#snippet rail()}<StoryRail storyId={data.story.id} current="map" />{/snippet}
	{#snippet center()}
		<div class="grid gap-4" data-block="story-map">
			<div class="page-head map-head">
				<h1>Map</h1>
				<div class="view-switch" role="group" aria-label="How the map is drawn">
					<button type="button" aria-pressed={view === 'journey'} onclick={() => show('journey')}>Journey</button>
					<button type="button" aria-pressed={view === 'sky'} onclick={() => show('sky')}>Constellation</button>
					<button type="button" aria-pressed={view === 'circle'} onclick={() => show('circle')}>Circle</button>
				</div>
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
				{#if view === 'journey'}
					<Journey chapters={data.chapters} themes={data.themes} always={data.always} />
				{:else if view === 'sky'}
					<Constellation chapters={data.chapters} themes={data.themes} always={data.always} />
				{:else if data.circle && data.circle.people.length > 0}
					<Circle circle={data.circle} />
				{:else}
					<p class="muted empty-state" data-circle-empty>Nobody else is named in the chapters read so far, so there is no circle to draw yet.</p>
				{/if}
			{/if}
		</div>
	{/snippet}
</Shell>

<style>
	.map-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
	}
	.view-switch {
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
