<script lang="ts">
	import type { StoryCardRow } from '#lib/server/data';
	import { parseStored, shortDate } from '#lib/time';
	import { castLine } from '#lib/text/cast-line';

	/** One story on the Stories page: the whole card links to its Workspace. */
	let { card }: { card: StoryCardRow } = $props();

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

	const chapterLine = $derived(`${card.chapters} chapter${card.chapters === 1 ? '' : 's'}${card.draft ? ' · draft' : ''}`);
</script>

<a class="story-card" href="/stories/{card.id}">
	<span class="story-card-title font-story">{card.title}</span>
	<span class="story-card-line muted">{castLine(card.cast.map((c) => c.name))}</span>
	<span class="story-card-line muted">{chapterLine}</span>
	<span class="story-card-line muted">worked on {workedWhen(card.workedAt)}</span>
</a>

<style>
	.story-card {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		min-height: 9.5rem;
		padding: 1.25rem;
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
	.story-card:hover,
	.story-card:focus-visible {
		transform: translateY(-2px);
		box-shadow: 0 8px 20px rgb(0 0 0 / 0.12);
	}
	.story-card:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.story-card-title {
		font-size: 1.15rem;
		font-weight: 600;
		line-height: 1.3;
	}
	.story-card-line {
		font-size: 0.9rem;
	}
</style>
