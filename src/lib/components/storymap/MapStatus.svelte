<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import { createFollower } from '#lib/client/follower.svelte';
	import { refusalIn, type MapScope } from '#lib/results/scopes';
	import { mapStandingLine } from '#lib/text/story-map';
	import type { MapStanding } from '#lib/server/data';

	/** The Map page's standing line, live run, unavailable sentence, failure and Draw/Update button. */
	let { standing, form }: { standing: MapStanding; form: unknown } = $props();

	const refusal = $derived(refusalIn<MapScope>(form, 'map'));
	const run = createFollower({
		stored: () => (standing.running ? { id: standing.running.generationId, live: true } : null),
		refresh: () => invalidateAll(),
	});
	const live = $derived(run.live);

	/**
	 * The sentence of a live map run.
	 * @param running the live run as the page data knows it
	 */
	function liveLine(running: NonNullable<MapStanding['running']>): string {
		if (running.part === 'people') return 'Working out who is who…';
		if (running.chapterNumber === null) return 'Naming the themes…';
		return `Reading chapter ${running.chapterNumber}… (${running.left} left)`;
	}

	const label = $derived(standing.read === 0 ? 'Draw the map' : 'Update the map');
	const showButton = $derived(standing.read === 0 || standing.pending > 0 || standing.themesStale || standing.circleStale);
</script>

<div class="map-status grid gap-2" data-block="map-status">
	<p class="standing" data-map-standing>{mapStandingLine(standing)}</p>
	{#if live}
		<div class="run-line" data-map-run>
			<span>{standing.running ? liveLine(standing.running) : 'Reading…'}</span>
			<form method="POST" action="?/stop" use:enhance class="contents">
				<ActionButton label="Stop" busyLabel="Stopping…" variant="destructive" size="sm" />
			</form>
		</div>
	{:else if run.error}
		<p class="error" role="alert" data-map-stream-error>{run.error}</p>
	{:else if standing.available === 'trial'}
		<p class="muted" data-map-unavailable="trial">Not available on the free trial. <a href="/settings/connections">Add your own API key</a> to draw the map.</p>
	{:else if standing.available === 'no-editor'}
		<p class="muted" data-map-unavailable="no-editor">Set up the editor in <a href="/settings/editor">Settings › Editor</a> to draw the map.</p>
	{:else}
		{#if standing.failed}
			<p class="error" role="alert" data-map-failed>{standing.failed}</p>
		{/if}
		<div class="buttons">
			{#if showButton}
				<form method="POST" action="?/draw" use:enhance>
					<ActionButton model variant="outline" size="sm" {label} busyLabel="Starting…" />
				</form>
			{/if}
			{#if standing.read > 0}
				<form method="POST" action="?/redraw" use:enhance data-map-redraw>
					<ActionButton model variant="ghost" size="sm" label="Read all again" busyLabel="Starting…" />
				</form>
				<span class="muted">Reads every chapter again: {standing.total === 1 ? '1 editor call' : `${standing.total} editor calls`}, then the themes.</span>
			{/if}
		</div>
	{/if}
	<ErrorSlot error={refusal?.error ?? null} link={refusal?.link ?? null} />
</div>

<style>
	.map-status {
		margin: 0;
	}
	.standing {
		margin: 0;
		font-size: 0.95rem;
	}
	.buttons {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.6rem;
	}
	.run-line {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.6rem;
	}
	.error {
		margin: 0;
		color: var(--save-failed);
		font-size: 0.9rem;
	}
	.muted {
		margin: 0;
		color: var(--muted-foreground);
		font-size: 0.875rem;
	}
	.muted a {
		text-decoration: underline;
	}
</style>
