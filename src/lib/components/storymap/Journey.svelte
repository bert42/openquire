<script lang="ts">
	import MapCard from './MapCard.svelte';
	import { aroundRows, journeyLayout, smoothPath } from '#lib/text/story-map-layout';
	import { mapTitle, type Theme } from '#lib/text/story-map';
	import type { MapChapter } from '#lib/server/data';

	/** The Journey drawing: the tension curve through the chapters, theme bands behind and the "Who was around" strip. */
	let { chapters, themes, always }: { chapters: MapChapter[]; themes: Theme[]; always: string[] } = $props();

	const tensions = $derived(chapters.map((c) => c.facts?.tension ?? 5));
	const layout = $derived(journeyLayout(tensions));
	const points = $derived(layout.points);
	const people = $derived(chapters.map((c) => c.facts?.people ?? []));
	const rows = $derived(aroundRows(people, always));
	const right = $derived(layout.width - 50);
	const height = $derived(Math.max(470, layout.base + 84 + Math.max(0, rows.length - 1) * 22 + 20));
	const linePath = $derived(smoothPath(points));
	const areaPath = $derived(points.length > 0 ? `${linePath} L${right},${layout.base} L${layout.left},${layout.base} Z` : '');

	/** The active chapter (hovered or focused) whose card is shown. */
	let active = $state<number | null>(null);
	const activeChapter = $derived(chapters.find((c) => c.id === active) ?? null);

	/**
	 * The colour of a chapter's mood; a chapter without facts is a muted hollow dot.
	 * @param chapter the chapter
	 */
	function colorOf(chapter: MapChapter): string {
		return chapter.facts ? `var(--mood-${chapter.facts.mood})` : 'var(--chart-muted)';
	}

	/**
	 * The colour of a theme band by its place in the list.
	 * @param index the theme's index
	 */
	function themeColor(index: number): string {
		return `var(--theme-${index % 4})`;
	}

	/**
	 * The horizontal extent of a theme's band, in the chapter places it covers.
	 * @param theme the theme, by current chapter numbers
	 */
	function bandOf(theme: Theme): { x0: number; x1: number } | null {
		const from = chapters.findIndex((c) => c.number === theme.from);
		const to = chapters.findIndex((c) => c.number === theme.to);
		if (from < 0 || to < 0) return null;
		return { x0: points[from]![0] - 40, x1: points[to]![0] + 40 };
	}

	/**
	 * A chapter title cut to fit above its point.
	 * @param title the chapter title
	 */
	function shortTitle(title: string): string {
		return title.length > 34 ? `${title.slice(0, 33)}…` : title;
	}

	/**
	 * How a chapter's labels line up with its point: the first starts at its point and the last ends at its point, so
	 * neither runs past the drawing's edge; the rest are centred.
	 * @param i the chapter's place
	 * @param n how many chapters there are
	 */
	function anchorOf(i: number, n: number): 'start' | 'middle' | 'end' {
		if (n <= 1) return 'middle';
		if (i === 0) return 'start';
		if (i === n - 1) return 'end';
		return 'middle';
	}

	/**
	 * A person's name cut to fit the strip's label column.
	 * @param name the person's name
	 */
	function shortPerson(name: string): string {
		return name.length > 20 ? `${name.slice(0, 19)}…` : name;
	}

	/**
	 * The label under the axis: the chapter's number and place, or that it is not read yet.
	 * @param chapter the chapter
	 */
	function placeLabel(chapter: MapChapter): string {
		const place = chapter.facts ? chapter.facts.place : 'Not read yet';
		return `${chapter.number} · ${place.length > 34 ? `${place.slice(0, 33)}…` : place}`;
	}
</script>

<div class="journey-wrap">
	<div class="scroller">
		<svg
			class="journey"
			viewBox="0 0 {layout.width} {height}"
			style={`width: max(100%, ${layout.width}px)`}
			role="group"
			aria-label="Story map: the journey"
		>
			<defs>
				<linearGradient id="journey-line" x1="0" x2="1" y1="0" y2="0">
					{#each chapters as chapter, i (chapter.id)}
						<stop offset={chapters.length === 1 ? 0 : i / (chapters.length - 1)} style={`stop-color: ${colorOf(chapter)}`} />
					{/each}
				</linearGradient>
				<linearGradient id="journey-area" x1="0" x2="0" y1="0" y2="1">
					<stop offset="0" style="stop-color: var(--foreground); stop-opacity: 0.14" />
					<stop offset="1" style="stop-color: var(--foreground); stop-opacity: 0" />
				</linearGradient>
			</defs>

			{#each themes as theme, index (theme.name + theme.from + theme.to)}
				{@const band = bandOf(theme)}
				{#if band}
					<rect x={band.x0} y="30" width={band.x1 - band.x0} height={layout.base - 10} rx="12" style={`fill: ${themeColor(index)}`} opacity="0.12" />
					<text x={band.x0 + 12} y="48" class="theme-name" style={`fill: ${themeColor(index)}`}>{theme.name}</text>
				{/if}
			{/each}

			{#if points.length > 0}
				<path d={areaPath} fill="url(#journey-area)" />
				<path d={linePath} fill="none" stroke="url(#journey-line)" stroke-width="4" stroke-linecap="round" />
			{/if}

			<line x1={layout.left - 30} x2={right + 30} y1={layout.base} y2={layout.base} class="axis" />

			{#each chapters as chapter, i (chapter.id)}
				{@const p = points[i]!}
				{@const color = colorOf(chapter)}
				<a
					class="chapter-link"
					href={`/chapters/${chapter.id}`}
					aria-label={`Chapter ${chapter.number}: ${chapter.title}`}
					onmouseenter={() => (active = chapter.id)}
					onmouseleave={() => {
						if (active === chapter.id) active = null;
					}}
					onfocus={() => (active = chapter.id)}
					onblur={() => {
						if (active === chapter.id) active = null;
					}}
				>
					{#if chapter.facts}<circle cx={p[0]} cy={p[1]} r="22" style={`fill: ${color}`} opacity="0.14" />{/if}
					<circle
						cx={p[0]}
						cy={p[1]}
						r="9"
						class="chapter-dot"
						class:hollow={!chapter.facts}
						style={chapter.facts ? `stroke: ${color}` : undefined}
					/>
					<rect class="hit" x={p[0] - 45} y={layout.top - 30} width="90" height={layout.base - layout.top + 60} fill="transparent" />
				</a>
				<text x={p[0]} y={p[1] - (i % 2 === 1 ? 37 : 20)} text-anchor={anchorOf(i, chapters.length)} class="chapter-title">{shortTitle(mapTitle(chapter.title, chapter.number))}</text>
				<text x={p[0]} y={layout.base + (i % 2 === 1 ? 33 : 18)} text-anchor={anchorOf(i, chapters.length)} class="chapter-place">{placeLabel(chapter)}</text>
			{/each}

			{#if rows.length > 0}
				<text x="6" y={layout.base + 62} class="who-heading">WHO WAS AROUND</text>
				{#each rows as row, r (row.name)}
					{@const y = layout.base + 84 + r * 22}
					{@const color = `var(--around-${r % 6})`}
					{@const firstChapter = chapters[row.chapters[0]!]}
					<g data-around-row={row.name}>
						{#if firstChapter}
							<a class="person-link" href={`/chapters/${firstChapter.id}`} aria-label={`${row.name}: first seen in chapter ${firstChapter.number}`}>
								<title>{row.name}: first seen in chapter {firstChapter.number}</title>
								<text x="6" y={y + 4} class="who-name" style={`fill: ${color}`}>{shortPerson(row.name)}</text>
							</a>
						{/if}
						{#if row.chapters.length > 1}
							{@const first = points[row.chapters[0]!]}
							{@const last = points[row.chapters.at(-1)!]}
							{#if first && last}
								<line x1={first[0]} x2={last[0]} y1={y} y2={y} style={`stroke: ${color}`} stroke-width="1" opacity="0.35" stroke-dasharray="3 4" />
							{/if}
						{/if}
						{#each row.chapters as ci (ci)}
							{@const p = points[ci]}
							{@const chapter = chapters[ci]}
							{#if p && chapter}
								<a
									class="person-link"
									href={`/chapters/${chapter.id}`}
									aria-label={`${row.name} in chapter ${chapter.number}: ${chapter.title}`}
									onmouseenter={() => (active = chapter.id)}
									onmouseleave={() => {
										if (active === chapter.id) active = null;
									}}
									onfocus={() => (active = chapter.id)}
									onblur={() => {
										if (active === chapter.id) active = null;
									}}
								>
									<rect x={p[0] - 30} y={y - 10} width="60" height="20" fill="transparent" />
									<rect class="pill" x={p[0] - 18} y={y - 5} width="36" height="10" rx="5" style={`fill: ${color}`} opacity="0.85" />
								</a>
							{/if}
						{/each}
					</g>
				{/each}
			{/if}
		</svg>
	</div>
	<div class="card-layer"><MapCard chapter={activeChapter} /></div>
</div>

<style>
	.journey-wrap {
		--mood-calm: #3d7c6b;
		--mood-warm: #b8663a;
		--mood-uneasy: #96701c;
		--mood-tense: #b8561a;
		--mood-dark: #9c2f47;
		--mood-bright: #8a7716;
		--theme-0: #4c7048;
		--theme-1: #6b4f92;
		--theme-2: #8a6a35;
		--theme-3: #3f6b86;
		--around-0: #8a6a1c;
		--around-1: #2f7a68;
		--around-2: #70489a;
		--around-3: #b8561a;
		--around-4: #3f6a9a;
		--around-5: #9a4a56;
		--chart-muted: var(--muted-foreground);
		position: relative;
		border: 1px solid var(--border);
		border-radius: calc(var(--radius) + 2px);
		background: var(--card);
	}
	:global(.dark) .journey-wrap {
		--mood-calm: #7fb6a4;
		--mood-warm: #e6a57e;
		--mood-uneasy: #d9b45a;
		--mood-tense: #e0803f;
		--mood-dark: #b0445a;
		--mood-bright: #f3e6a0;
		--theme-0: #6f8f6a;
		--theme-1: #8a6fb0;
		--theme-2: #b08a4f;
		--theme-3: #6fa0bd;
		--around-0: #d9b45a;
		--around-1: #7fb6a4;
		--around-2: #b58ad6;
		--around-3: #e0803f;
		--around-4: #8fb0d9;
		--around-5: #c98d8d;
	}
	.scroller {
		overflow-x: auto;
		scrollbar-width: thin;
		scrollbar-color: var(--border) transparent;
		padding: 0.75rem;
	}
	svg {
		display: block;
		height: auto;
	}
	.theme-name {
		font-family: var(--font-ui);
		font-size: 12px;
		letter-spacing: 0.08em;
		text-transform: uppercase;
	}
	.axis {
		stroke: var(--border);
	}
	.chapter-link {
		cursor: pointer;
		outline: none;
	}
	.person-link {
		cursor: pointer;
		outline: none;
	}
	.person-link:hover .pill,
	.person-link:focus-visible .pill {
		opacity: 1;
		stroke: var(--foreground);
		stroke-width: 1.5;
	}
	.person-link:hover .who-name,
	.person-link:focus-visible .who-name {
		text-decoration: underline;
	}
	.chapter-dot {
		fill: var(--card);
		stroke-width: 3;
	}
	.chapter-dot.hollow {
		fill: none;
		stroke: var(--chart-muted);
		stroke-width: 2;
		stroke-dasharray: 3 3;
	}
	.chapter-title {
		fill: var(--foreground);
		font-family: var(--font-story);
		font-size: 12.5px;
		pointer-events: none;
	}
	.chapter-place {
		fill: var(--muted-foreground);
		font-family: var(--font-ui);
		font-size: 11px;
		pointer-events: none;
	}
	.hit {
		pointer-events: all;
	}
	.chapter-link:focus-visible .chapter-dot {
		stroke: var(--ring);
		stroke-width: 4;
	}
	.who-heading {
		fill: var(--muted-foreground);
		font-family: var(--font-ui);
		font-size: 10px;
		letter-spacing: 0.06em;
	}
	.who-name {
		font-family: var(--font-ui);
		font-size: 10.5px;
	}
	.card-layer {
		position: absolute;
		top: 0.5rem;
		right: 0.5rem;
		z-index: 2;
	}
</style>
