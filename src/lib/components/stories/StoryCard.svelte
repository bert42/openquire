<script lang="ts">
	import type { StoryCardRow } from '#lib/server/data';
	import { parseStored, shortDate } from '#lib/time';
	import { castLine } from '#lib/text/cast-line';
	import Portrait from '#lib/components/characters/Portrait.svelte';

	/** The most faces a card shows; the rest are one "+N" circle. */
	const MAX_FACES = 5;

	/**
	 * One story on the Stories page: the whole card links to its Workspace, with the cast's faces on the right and the story picture, when it has one, faded behind.
	 * With `preview` it is the same card as a plain box (no link) showing the given picture at the given position, for the
	 * Story picture card on the story's settings: what the Stories page will show.
	 */
	let { card, preview = null }: { card: StoryCardRow; preview?: { src: string; position: number } | null } = $props();
	const hasPicture = $derived(preview !== null || card.pictureVersion > 0);

	/** The start of a local calendar day. */
	const dayStart = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

	/**
	 * When the story was last worked on: today, yesterday, or a date ("3 Dec", with the year when it is not this year).
	 * @param ts the stored UTC timestamp
	 * @param now the reference time (default: now)
	 */
	function workedWhen(ts: string, now: Date = new Date()): string {
		const d = parseStored(ts);
		if (!d) return '';
		const today = dayStart(now);
		const day = dayStart(d);
		if (day === today) return 'today';
		if (day === today - 86_400_000) return 'yesterday';
		return shortDate(d, now);
	}

	/** "3 chapters · draft · worked on today", on one line. */
	const metaLine = $derived(
		[`${card.chapters} chapter${card.chapters === 1 ? '' : 's'}`, card.draft ? 'draft' : '', workedWhen(card.workedAt) ? `worked on ${workedWhen(card.workedAt)}` : '']
			.filter(Boolean)
			.join(' · '),
	);
	const faces = $derived(card.cast.slice(0, MAX_FACES));
	const more = $derived(Math.max(0, card.cast.length - MAX_FACES));
</script>

<svelte:element
	this={preview ? 'div' : 'a'}
	class="story-card"
	class:has-picture={hasPicture}
	class:is-preview={preview !== null}
	href={preview ? undefined : `/stories/${card.id}`}
	data-story-card={preview ? undefined : ''}
	data-card-preview={preview ? '' : undefined}
	aria-hidden={preview ? 'true' : undefined}
>
	{#if hasPicture}
		<img
			class="story-card-bg"
			data-story-bg
			src={preview ? preview.src : `/stories/${card.id}/picture?v=${card.pictureVersion}`}
			alt=""
			loading={preview ? undefined : 'lazy'}
			style:object-position="50% {preview ? preview.position : card.picturePosition}%"
		/>
		<span class="story-card-fade" aria-hidden="true"></span>
	{/if}
	<span class="story-card-text">
		<span class="story-card-title font-story" title={card.title}>{card.title}</span>
		<span class="story-card-line">{castLine(card.cast.map((c) => c.name))}</span>
		<span class="story-card-line">{metaLine}</span>
	</span>
	{#if card.cast.length > 0}
		<span class="story-card-faces" data-cast-faces>
			{#each faces as c (c.id)}
				<span class="face" data-face title={c.name}><Portrait id={c.id} name={c.name} version={c.pictureVersion} size="xl" /></span>
			{/each}
			{#if more > 0}<span class="face face-more" data-more title="{more} more">+{more}</span>{/if}
		</span>
	{/if}
</svelte:element>

<style>
	.story-card {
		position: relative;
		isolation: isolate;
		overflow: hidden;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1.5rem;
		height: 10.6rem;
		padding: 0 2rem;
		border: 1px solid var(--border);
		border-radius: calc(var(--radius) + 2px);
		background: var(--card);
		color: inherit;
		text-decoration: none;
		box-shadow: 0 1px 2px rgb(0 0 0 / 0.05);
		transition:
			transform 120ms ease,
			box-shadow 120ms ease;
	}
	.story-card:not(.is-preview):hover,
	.story-card:focus-visible {
		transform: translateY(-2px);
		box-shadow: 0 8px 20px rgb(0 0 0 / 0.12);
	}
	.story-card:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.story-card-bg {
		position: absolute;
		inset: 0;
		z-index: -2;
		width: 100%;
		height: 100%;
		object-fit: cover;
		opacity: 0.55;
	}
	/* The card colour, solid under the text column (which is capped to the solid part) and gone at 85%: what keeps the text readable over any picture. */
	.story-card-fade {
		position: absolute;
		inset: 0;
		z-index: -1;
		background: linear-gradient(90deg, var(--card) 0, var(--card) 52%, transparent 85%);
	}
	.story-card-text {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		min-width: 0;
		max-width: 48%;
	}
	.story-card-title {
		font-size: 1.7rem;
		font-weight: 600;
		line-height: 1.2;
		overflow-wrap: anywhere;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
	}
	.story-card-line {
		font-size: 0.9rem;
		color: color-mix(in srgb, var(--foreground) 80%, var(--card));
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.story-card-faces {
		display: flex;
		flex: 0 0 auto;
		padding-left: 1.2rem;
	}
	.face {
		display: grid;
		margin-left: -1.2rem;
		border-radius: 50%;
		box-shadow: 0 0 0 3px var(--card);
	}
	.face-more {
		place-items: center;
		width: 4.75rem;
		height: 4.75rem;
		background: var(--muted);
		color: var(--muted-foreground);
		font-size: 1.1rem;
		font-weight: 600;
	}
	@media (max-width: 42rem) {
		.story-card {
			flex-direction: column;
			align-items: flex-start;
			justify-content: flex-start;
			gap: 1rem;
			height: auto;
			min-height: 10.6rem;
			padding: 1.25rem;
		}
		.story-card-text {
			max-width: 100%;
		}
		/* Stacked: text on top, so the card colour is solid down past the text and fades toward the faces. */
		.story-card-fade {
			background: linear-gradient(180deg, var(--card) 0, var(--card) 78%, transparent 100%);
		}
		.story-card-faces {
			max-width: 100%;
		}
	}
	/* Phones: five faces and the "+N" circle are about 361px at full size and would clip, so they overlap more and may wrap to a second row. */
	@media (max-width: 26rem) {
		.story-card-faces {
			flex-wrap: wrap;
			row-gap: 0.4rem;
			padding-left: 1.8rem;
		}
		.face {
			margin-left: -1.8rem;
		}
	}
</style>
