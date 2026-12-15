<script lang="ts">
	import { enhance } from '$app/forms';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import StarterLock from './StarterLock.svelte';
	import type { StarterCard } from '#lib/server/data';

	/**
	 * One ready-made character on offer: portrait, name, a line, tags and, for a mature one, its rating. The upper part
	 * (portrait, name, line) is one button that opens the starter's detail window (onopen). Add copies it into the
	 * library; once a character of that name is there, the card says so instead. A locked one shows its portrait in grey
	 * and dimmed, and the lock line in place of Add.
	 */
	let { starter, error = null, onopen }: { starter: StarterCard; error?: string | null; onopen: (slug: string) => void } = $props();
</script>

<div class="starter-card" data-starter={starter.slug} data-added={starter.added ? '' : undefined} data-locked={starter.locked ? '' : undefined}>
	<button type="button" class="starter-open" aria-haspopup="dialog" onclick={() => onopen(starter.slug)}>
		<img class="starter-picture" src="/starters/{starter.slug}/picture" alt="" loading="lazy" width="768" height="768" />
		<span class="starter-intro">
			<span class="starter-head">
				<span class="starter-name font-story">{starter.name}</span>
				{#if starter.rating === 'mature'}<span class="starter-rating" title="Written for mature stories">mature</span>{/if}
			</span>
			<span class="starter-line">{starter.line}</span>
		</span>
	</button>
	<div class="starter-body">
		<span class="starter-tags">{#each starter.tags as tag (tag)}<span class="starter-tag">{tag}</span>{/each}</span>
		{#if starter.added}
			<span class="starter-added">✓ among your characters</span>
		{:else if starter.locked}
			<StarterLock />
		{:else}
			<form method="POST" action="?/addStarter" use:enhance class="contents">
				<input type="hidden" name="slug" value={starter.slug} />
				<ActionButton label="Add to my characters" busyLabel="Adding…" variant="outline" size="sm" />
			</form>
		{/if}
		{#if error}<p class="starter-error" role="alert">{error}</p>{/if}
	</div>
</div>

<style>
	.starter-card {
		display: flex;
		flex-direction: column;
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: calc(var(--radius) + 4px);
		background: var(--card);
		box-shadow: 0 1px 3px rgb(60 40 10 / 0.08);
		transition:
			transform 120ms ease,
			box-shadow 120ms ease;
	}
	.starter-card:hover,
	.starter-card:focus-within {
		transform: translateY(-2px);
		box-shadow: 0 8px 20px rgb(0 0 0 / 0.12);
	}
	.starter-open {
		display: flex;
		flex-direction: column;
		width: 100%;
		padding: 0;
		border: 0;
		background: none;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.starter-open:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: -2px;
		border-radius: calc(var(--radius) + 4px) calc(var(--radius) + 4px) 0 0;
	}
	.starter-picture {
		display: block;
		width: 100%;
		height: auto;
		aspect-ratio: 1;
		object-fit: cover;
		background: var(--muted);
	}
	[data-locked] .starter-picture {
		filter: grayscale(1);
		opacity: 0.6;
	}
	.starter-intro {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		padding: 0.75rem 0.85rem 0;
	}
	.starter-body {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: 0.4rem;
		padding: 0.4rem 0.85rem 0.85rem;
	}
	.starter-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.starter-name {
		font-size: 1.1rem;
		font-weight: 600;
	}
	.starter-rating {
		padding: 0 0.4rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		color: var(--muted-foreground);
		font-size: 0.68rem;
	}
	.starter-line {
		color: color-mix(in srgb, var(--foreground) 80%, var(--muted-foreground));
		font-size: 0.85rem;
		line-height: 1.4;
	}
	.starter-tags {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem;
		margin-bottom: auto;
	}
	.starter-tag {
		padding: 0.05rem 0.45rem;
		border-radius: 999px;
		background: var(--muted);
		color: var(--muted-foreground);
		font-size: 0.72rem;
	}
	.starter-added {
		margin-top: 0.3rem;
		color: var(--save-saved);
		font-size: 0.8rem;
		font-weight: 600;
	}
	.starter-error {
		margin: 0;
		color: var(--save-failed);
		font-size: 0.8rem;
	}
	@media (prefers-reduced-motion: reduce) {
		.starter-card {
			transition: none;
		}
		.starter-card:hover,
		.starter-card:focus-within {
			transform: none;
		}
	}
</style>
