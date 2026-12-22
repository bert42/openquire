<script lang="ts">
	import { circleLayout } from '#lib/text/story-map-layout';
	import type { Side } from '#lib/text/story-map';
	import type { MapCircle } from '#lib/server/data';

	/**
	 * The Circle drawing: the story's central character in the middle (their portrait when they have one) and everyone
	 * they met around them. Nearer means the person matters more to them, a bigger dot means more chapters, the colour
	 * says whose side they are on, and a faint line joins two people who share a chapter. A person is a link to the
	 * chapter they first appear in; hovering or focusing one shows what they are to the centre and their chapters.
	 */
	let { circle }: { circle: MapCircle } = $props();

	const layout = $derived(circleLayout(circle.people.map((p) => ({ bond: p.bond, count: p.chapters.length }))));
	const cx = $derived(layout.center[0]);
	const cy = $derived(layout.center[1]);
	const judged = $derived(circle.people.some((p) => p.bond !== null));

	/** The person (index) whose card is shown. */
	let active = $state<number | null>(null);
	const activePerson = $derived(active === null ? null : (circle.people[active] ?? null));

	const SIDE_TEXT: Record<Side, string> = { with: 'on their side', against: 'against them', both: 'both with and against them', neither: 'on neither side' };

	/**
	 * The colour of a person's side; someone not judged yet is muted.
	 * @param side the side, or null
	 */
	function colorOf(side: Side | null): string {
		return side === null ? 'var(--chart-muted)' : `var(--side-${side})`;
	}

	/**
	 * A text cut to a length for a label.
	 * @param text the text
	 * @param max the most characters shown
	 */
	function short(text: string, max: number): string {
		return text.length > max ? `${text.slice(0, max - 1)}…` : text;
	}

	/**
	 * A person's chapters as a phrase.
	 * @param numbers the chapter numbers
	 */
	function chaptersLine(numbers: number[]): string {
		return `${numbers.length === 1 ? 'Chapter' : 'Chapters'} ${numbers.join(', ')}`;
	}
</script>

<div class="circle-wrap">
	<div class="scroller">
		<svg viewBox="0 0 {layout.width} {layout.height}" role="group" aria-label="Story map: the circle around {circle.center.name}">
			<defs>
				<clipPath id="circle-portrait"><circle {cx} {cy} r="46" /></clipPath>
			</defs>

			{#each layout.rings as ring (ring)}
				<circle {cx} {cy} r={ring} class="ring" />
			{/each}

			{#each circle.pairs as pair (pair[0] + '-' + pair[1])}
				{@const a = layout.points[pair[0]]}
				{@const b = layout.points[pair[1]]}
				{#if a && b}
					<line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} class="pair" class:lit={active === pair[0] || active === pair[1]} />
				{/if}
			{/each}

			{#each circle.people as person, i (person.name)}
				{@const p = layout.points[i]!}
				<line x1={cx} y1={cy} x2={p[0]} y2={p[1]} class="spoke" style={`stroke: ${colorOf(person.side)}`} opacity={person.bond === null ? 0.15 : 0.12 + person.bond * 0.1} stroke-width={person.bond === null ? 1 : 0.6 + person.bond * 0.5} />
			{/each}

			<g data-circle-center={circle.center.name}>
				<circle {cx} {cy} r="50" class="center-ring" />
				{#if circle.center.characterId !== null && circle.center.pictureVersion > 0}
					<image
						href={`/characters/${circle.center.characterId}/picture?v=${circle.center.pictureVersion}`}
						x={cx - 46}
						y={cy - 46}
						width="92"
						height="92"
						preserveAspectRatio="xMidYMid slice"
						clip-path="url(#circle-portrait)"
					/>
				{:else}
					<circle {cx} {cy} r="46" class="center-plain" />
					<text x={cx} y={cy + 12} text-anchor="middle" class="center-initial">{circle.center.name.trim().slice(0, 1).toUpperCase()}</text>
				{/if}
				<text x={cx} y={cy + 72} text-anchor="middle" class="center-name">{circle.center.name}</text>
			</g>

			{#each circle.people as person, i (person.name)}
				{@const p = layout.points[i]!}
				{@const r = layout.radius[i]!}
				{@const color = colorOf(person.side)}
				<a
					class="person-link"
					href={`/chapters/${person.firstChapterId}`}
					aria-label={`${person.name}: ${person.words !== '' ? person.words + '; ' : ''}${chaptersLine(person.chapters).toLowerCase()}`}
					data-circle-person={person.name}
					onmouseenter={() => (active = i)}
					onmouseleave={() => {
						if (active === i) active = null;
					}}
					onfocus={() => (active = i)}
					onblur={() => {
						if (active === i) active = null;
					}}
				>
					<circle cx={p[0]} cy={p[1]} r={r + 10} fill="transparent" />
					<circle cx={p[0]} cy={p[1]} r={r + 5} style={`fill: ${color}`} opacity="0.16" />
					<circle cx={p[0]} cy={p[1]} {r} class="person-dot" class:unjudged={person.bond === null} style={person.bond === null ? undefined : `fill: ${color}`} />
					<text x={p[0]} y={p[1] + r + 16} text-anchor="middle" class="person-name">{short(person.name, 24)}</text>
					{#if person.words !== ''}
						<text x={p[0]} y={p[1] + r + 30} text-anchor="middle" class="person-words">{short(person.words, 34)}</text>
					{/if}
				</a>
			{/each}
		</svg>
	</div>
	<p class="legend">
		<span><i style="background: var(--side-with)"></i>on {circle.center.name}'s side</span>
		<span><i style="background: var(--side-against)"></i>against</span>
		<span><i style="background: var(--side-both)"></i>both</span>
		<span><i style="background: var(--side-neither)"></i>neither</span>
		<span class="how">Nearer: matters more. Bigger: in more chapters.{judged ? '' : ' Not judged yet: update the map.'}</span>
	</p>
	{#if activePerson}
		<div class="card" data-circle-card>
			<div class="card-name">{activePerson.name}</div>
			{#if activePerson.words !== ''}<div>{activePerson.words}</div>{/if}
			{#if activePerson.side !== null}<div class="card-meta">{SIDE_TEXT[activePerson.side]} · bond {activePerson.bond}/5</div>{/if}
			<div class="card-meta">{chaptersLine(activePerson.chapters)}</div>
		</div>
	{/if}
</div>

<style>
	.circle-wrap {
		position: relative;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--card);
		--chart-muted: var(--muted-foreground);
		--side-with: #2f8a6b;
		--side-against: #b83a57;
		--side-both: #b07a12;
		--side-neither: #7d7668;
	}
	:global(.dark) .circle-wrap {
		--side-with: #6fc3a3;
		--side-against: #e0607c;
		--side-both: #e3b04e;
		--side-neither: #a39a8a;
	}
	.scroller {
		overflow-x: auto;
		padding: 0.5rem;
		scrollbar-width: thin;
		scrollbar-color: var(--border) transparent;
	}
	svg {
		display: block;
		width: 100%;
		min-width: 720px;
		max-height: 82vh;
		margin: 0 auto;
	}
	.ring {
		fill: none;
		stroke: var(--border);
		stroke-dasharray: 2 6;
	}
	.pair {
		stroke: var(--muted-foreground);
		stroke-width: 0.7;
		opacity: 0.18;
	}
	.pair.lit {
		opacity: 0.6;
	}
	.center-ring {
		fill: var(--card);
		stroke: var(--brand);
		stroke-width: 2.5;
	}
	.center-plain {
		fill: var(--muted);
	}
	.center-initial {
		fill: var(--foreground);
		font-family: var(--font-story);
		font-size: 34px;
	}
	.center-name {
		fill: var(--foreground);
		font-family: var(--font-story);
		font-size: 16px;
		font-weight: 600;
	}
	.person-link {
		cursor: pointer;
		outline: none;
	}
	.person-dot {
		stroke: var(--card);
		stroke-width: 2;
	}
	.person-dot.unjudged {
		fill: var(--card);
		stroke: var(--chart-muted);
		stroke-dasharray: 3 3;
	}
	.person-link:hover .person-dot,
	.person-link:focus-visible .person-dot {
		stroke: var(--foreground);
	}
	.person-name {
		fill: var(--foreground);
		font-family: var(--font-ui);
		font-size: 12.5px;
		font-weight: 600;
	}
	.person-words {
		fill: var(--muted-foreground);
		font-family: var(--font-ui);
		font-size: 11px;
	}
	.legend {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem 1.1rem;
		margin: 0;
		padding: 0.25rem 1rem 0.9rem;
		color: var(--muted-foreground);
		font-size: 0.8rem;
	}
	.legend i {
		display: inline-block;
		width: 0.65rem;
		height: 0.65rem;
		margin-right: 0.35rem;
		border-radius: 50%;
	}
	.how {
		margin-left: auto;
	}
	.card {
		position: absolute;
		top: 0.75rem;
		left: 0.75rem;
		max-width: 18rem;
		padding: 0.6rem 0.75rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--popover, var(--card));
		box-shadow: 0 8px 30px rgb(0 0 0 / 0.25);
		font-size: 0.85rem;
		line-height: 1.4;
		pointer-events: none;
	}
	.card-name {
		font-family: var(--font-story);
		font-size: 1rem;
		font-weight: 600;
	}
	.card-meta {
		color: var(--muted-foreground);
		font-size: 0.78rem;
	}
</style>
