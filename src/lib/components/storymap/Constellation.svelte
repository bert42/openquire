<script lang="ts">
	import MapCard from './MapCard.svelte';
	import { MOOD_COLOR, satellites, skyLayout } from '#lib/text/story-map-layout';
	import { mapTitle, type Theme } from '#lib/text/story-map';
	import type { MapChapter } from '#lib/server/data';

	/** The Constellation drawing: a star per chapter in a night sky, theme constellations and people as small stars. */
	let { chapters, themes, always }: { chapters: MapChapter[]; themes: Theme[]; always: string[] } = $props();

	const THEME_COLORS = ['#7fae78', '#a98fd4', '#d1a862', '#6fa8c7', '#c98690'];
	const PERSON_COLORS = ['#ffd98a', '#9be3cf', '#d3a8ff', '#ffb07a', '#a9c8ff', '#f2a3a3', '#c8e39b', '#e3c59b', '#9bd3e3', '#e39bcf'];

	const tensions = $derived(chapters.map((c) => c.facts?.tension ?? 5));
	const layout = $derived(skyLayout(tensions));
	const points = $derived(layout.points);
	/** Who was in each chapter, without those who are in every one (they would circle every star). */
	const everywhere = $derived(new Set(always.map((name) => name.trim().toLowerCase())));
	const people = $derived(chapters.map((c) => (c.facts?.people ?? []).filter((name) => !everywhere.has(name.toLowerCase()))));
	const satellites_ = $derived(satellites(points, people));
	const stars = $derived(seededStars(layout.width, layout.height));

	type Span = { a: number; b: number; color: string; name: string; x: number; y: number };
	const spans = $derived.by((): Span[] => {
		const out: Span[] = [];
		themes.forEach((theme, index) => {
			const a = chapters.findIndex((c) => c.number === theme.from);
			const b = chapters.findIndex((c) => c.number === theme.to);
			if (a < 0 || b < a) return;
			const pts = points.slice(a, b + 1);
			if (pts.length === 0) return;
			const cx = pts.reduce((sum, p) => sum + p[0], 0) / pts.length;
			const cy = Math.max(...pts.map((p) => p[1])) + 70;
			out.push({ a, b, color: THEME_COLORS[index % THEME_COLORS.length]!, name: theme.name, x: round1(cx), y: round1(Math.min(cy, 500)) });
		});
		return out;
	});
	const segments = $derived(chapters.slice(0, -1).map((_, i) => spans.find((span) => i >= span.a && i < span.b) ?? null));

	type PersonGroup = { name: string; color: string; points: { x: number; y: number; chapter: number }[] };
	const groups = $derived.by((): PersonGroup[] => {
		const map = new Map<string, PersonGroup>();
		for (const sat of satellites_) {
			const name = sat.name.trim();
			if (name === '') continue;
			const key = name.toLowerCase();
			let group = map.get(key);
			if (!group) {
				group = { name, color: PERSON_COLORS[map.size % PERSON_COLORS.length]!, points: [] };
				map.set(key, group);
			}
			group.points.push({ x: sat.x, y: sat.y, chapter: sat.chapter });
		}
		return [...map.values()];
	});

	/** The active chapter (hovered or focused) whose card is shown. */
	let active = $state<number | null>(null);
	const activeChapter = $derived(chapters.find((c) => c.id === active) ?? null);

	/**
	 * How a chapter's label lines up with its star: the first starts at its star and the last ends at its star, so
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
	 * A number rounded to one decimal.
	 * @param n the number
	 */
	function round1(n: number): number {
		const v = Math.round(n * 10) / 10;
		return v === 0 ? 0 : v;
	}

	/**
	 * The fixed-seed background stars across the whole drawn sky.
	 * @param width the drawing's width
	 * @param height the drawing's height
	 */
	function seededStars(width: number, height: number): { cx: number; cy: number; r: number; o: number }[] {
		let seed = 7;
		const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
		const out: { cx: number; cy: number; r: number; o: number }[] = [];
		for (let i = 0; i < 220; i++) {
			const cx = rnd() * width;
			const cy = rnd() * height;
			const r = rnd() * 1.1 + 0.2;
			const o = rnd() * 0.5 + 0.1;
			out.push({ cx, cy, r, o });
		}
		return out;
	}

	/**
	 * The thin arc joining a returning person's two stars.
	 * @param a the earlier star
	 * @param b the later star
	 */
	function arc(a: { x: number; y: number }, b: { x: number; y: number }): string {
		return `M${a.x},${a.y} Q${round1((a.x + b.x) / 2)},${round1(Math.min(a.y, b.y) - 60)} ${b.x},${b.y}`;
	}
</script>

<div class="sky-wrap">
	<div class="scroller">
		<svg viewBox="0 0 {layout.width} {layout.height}" style={`width: max(100%, ${layout.width}px)`} role="group" aria-label="Story map: the constellation">
			<defs>
				<radialGradient id="sky-bg" cx="30%" cy="20%" r="90%">
					<stop offset="0" stop-color="#1d2340" />
					<stop offset="0.6" stop-color="#0c0d18" />
					<stop offset="1" stop-color="#07070d" />
				</radialGradient>
				<filter id="sky-glow" x="-200%" y="-200%" width="500%" height="500%">
					<feGaussianBlur stdDeviation="7" result="blur" />
					<feMerge>
						<feMergeNode in="blur" />
						<feMergeNode in="SourceGraphic" />
					</feMerge>
				</filter>
			</defs>

			<rect x="0" y="0" width={layout.width} height={layout.height} fill="url(#sky-bg)" />
			{#each stars as star, i (i)}
				<circle cx={star.cx} cy={star.cy} r={star.r} fill="#cfd6ff" opacity={star.o} />
			{/each}

			{#each spans as span (span.name + span.a + span.b)}
				<text x={span.x} y={span.y} text-anchor="middle" class="theme-name" style={`fill: ${span.color}`}>{span.name}</text>
			{/each}

			{#each segments as span, i (i)}
				{@const a = points[i]}
				{@const b = points[i + 1]}
				{#if a && b}
					<line
						x1={a[0]}
						y1={a[1]}
						x2={b[0]}
						y2={b[1]}
						stroke={span ? span.color : '#55597a'}
						stroke-width={span ? 1.6 : 1}
						opacity={span ? 0.8 : 0.45}
						stroke-dasharray={span ? '' : '2 6'}
					/>
				{/if}
			{/each}

			{#each groups as group (group.name)}
				<g data-person={group.name}>
					{#each group.points as point, i (i)}
						{@const chapterPoint = points[point.chapter]}
						{#if i > 0}
							{@const prev = group.points[i - 1]!}
							<path d={arc(prev, point)} fill="none" stroke={group.color} stroke-width="0.8" opacity="0.45" />
						{/if}
						{#if chapterPoint}
							<line x1={point.x} y1={point.y} x2={chapterPoint[0]} y2={chapterPoint[1]} stroke={group.color} stroke-width="0.5" opacity="0.3" />
						{/if}
						{@const chapter = chapters[point.chapter]}
						{#if chapter}
							<a
								class="person-link"
								href={`/chapters/${chapter.id}`}
								aria-label={`${group.name} in chapter ${chapter.number}: ${chapter.title}`}
								onmouseenter={() => (active = chapter.id)}
								onmouseleave={() => {
									if (active === chapter.id) active = null;
								}}
								onfocus={() => (active = chapter.id)}
								onblur={() => {
									if (active === chapter.id) active = null;
								}}
							>
								<title>{group.name}</title>
								<circle cx={point.x} cy={point.y} r="9" fill="transparent" />
								<circle class="person-star" cx={point.x} cy={point.y} r="3.2" fill={group.color} filter="url(#sky-glow)" />
								{#if i === 0}
									<text x={point.x + 7} y={point.y + 4} class="person-name" style={`fill: ${group.color}`}>{group.name}</text>
								{/if}
							</a>
						{/if}
					{/each}
				</g>
			{/each}

			{#each chapters as chapter, i (chapter.id)}
				{@const p = points[i]!}
				{@const radius = layout.radius[i]!}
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
					{#if chapter.facts}
						{@const color = MOOD_COLOR[chapter.facts.mood]}
						<circle cx={p[0]} cy={p[1]} r={radius * 2.2} fill={color} opacity="0.12" />
						<circle cx={p[0]} cy={p[1]} r={radius} fill={color} filter="url(#sky-glow)" />
						<circle cx={p[0]} cy={p[1]} r={radius * 0.45} fill="#fff" opacity="0.9" />
					{:else}
						<circle cx={p[0]} cy={p[1]} r={radius} class="hollow-star" />
					{/if}
					<circle class="hit" cx={p[0]} cy={p[1]} r="34" fill="transparent" />
				</a>
				<text x={p[0]} y={p[1] - radius - 12} text-anchor={anchorOf(i, chapters.length)} class="chapter-title">{chapter.number}. {mapTitle(chapter.title, chapter.number)}</text>
			{/each}
		</svg>
	</div>
	<div class="card-layer"><MapCard chapter={activeChapter} /></div>
</div>

<style>
	.sky-wrap {
		position: relative;
		border: 1px solid #2a2f55;
		border-radius: calc(var(--radius) + 2px);
		background: #07070d;
	}
	.scroller {
		overflow-x: auto;
		scrollbar-width: thin;
		scrollbar-color: #3a3f63 transparent;
		padding: 0.5rem;
	}
	svg {
		display: block;
		height: auto;
		border-radius: var(--radius);
	}
	.theme-name {
		font-family: var(--font-ui);
		font-size: 13px;
		letter-spacing: 0.3em;
		text-transform: uppercase;
		opacity: 0.8;
	}
	.person-link {
		cursor: pointer;
		outline: none;
	}
	.person-link:hover .person-star,
	.person-link:focus-visible .person-star {
		r: 5px;
	}
	.person-link:hover .person-name,
	.person-link:focus-visible .person-name {
		text-decoration: underline;
	}
	.chapter-link {
		cursor: pointer;
		outline: none;
	}
	.hollow-star {
		fill: none;
		stroke: #8b93b8;
		stroke-width: 1.6;
		stroke-dasharray: 3 3;
		opacity: 0.9;
	}
	.chapter-title {
		fill: #f1ecff;
		font-family: var(--font-story);
		font-size: 12.5px;
		pointer-events: none;
	}
	.hit {
		pointer-events: all;
	}
	.chapter-link:focus-visible .hollow-star,
	.chapter-link:focus-visible > circle:not([fill='transparent']) {
		stroke: #ffffff;
		stroke-width: 2.5;
	}
	.person-name {
		font-family: var(--font-ui);
		font-size: 10.5px;
		opacity: 0.9;
	}
	.card-layer {
		position: absolute;
		top: 0.75rem;
		right: 0.75rem;
		z-index: 2;
	}
</style>
