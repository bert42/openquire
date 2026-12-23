<script lang="ts">
	import Logo from '#lib/components/Logo.svelte';
	import PostTeaser from '#lib/components/hosted/PostTeaser.svelte';
	import PublicNav from '#lib/components/hosted/PublicNav.svelte';
	import PublicFooter from '#lib/components/hosted/PublicFooter.svelte';
	import { tryLine } from '#lib/components/hosted/landing';
	import { Button } from '#lib/components/ui/button/index';
	import type { PageProps } from './$types';

	/**
	 * The landing page (hosted): what OpenQuire is, the two ways in (try it here, or install it), eight pictures of the
	 * app, a word to people coming from SillyTavern, what to know before signing up and, when the site has a blog, its three newest posts. Calm and bookish like the app: the story font for the words that matter,
	 * the app's own colours, no marketing furniture.
	 */
	let { data }: PageProps = $props();

	const TITLE = 'OpenQuire: write long fiction with a model, chapter by chapter';
	const SUMMARY = 'A writing workbench for long stories with an LLM. Imports SillyTavern cards and chats. Open source, runs locally or hosted.';

	/** The eight pictures: the file in /landing, its heading, its sentence and what it shows (for the alt text). */
	const SHOTS = [
		{ file: 'workspace', heading: 'Workspace', text: 'Brainstorm, guide and draft the next chapter in one place.', alt: 'The Workspace: a brainstorm conversation with the model beside the guide and the chapter being drafted.' },
		{ file: 'stories', heading: 'Stories', text: 'Every story on one shelf, with its cast and a picture painted from the story itself.', alt: 'The Stories page as posters: a card per story with a painted scene above its title and its cast portraits.' },
		{ file: 'characters', heading: 'Characters', text: 'A library of characters your stories share, with pictures.', alt: 'The Characters library: a grid of character cards with portraits.' },
		{ file: 'cast', heading: 'Cast from the chapters', text: 'Import a story or a chat, and the editor finds the people in it and drafts their sheets. You choose who joins the cast.', alt: 'The Cast page: a person the editor found in the chapters, with a drafted Personality, Looks, Voice and place in the story, and the buttons Add to cast and Skip.' },
		{ file: 'review', heading: 'Review', text: 'An editor model reads the draft against the story so far; you accept or dismiss each finding.', alt: 'The Review screen: a chapter with numbered findings from the editor model, each to accept or dismiss.' },
		{ file: 'plan', heading: 'Plan', text: 'Ask for directions, pick beats, and keep the chapters ahead in view.', alt: 'The Plan screen: suggested directions and beats for the chapters ahead.' },
		{ file: 'map', heading: 'Map', text: 'The editor reads the chapters and draws the story: how tense each one is, the stretches it falls into, and who was around.', alt: 'The Map page: a tension curve through ten chapters with two named stretches behind it, and under it a strip showing which people appear in which chapters.' },
		{ file: 'circle', heading: 'Who is who', text: 'Everyone your main character met, nearer the more they matter, coloured by whose side they are on.', alt: 'The Circle on the Map page: the main character\'s portrait in the middle and eight people around her, each with a few words saying what they are to her.' },
	];
</script>

<svelte:head>
	<title>{TITLE}</title>
	<meta name="description" content={SUMMARY} />
	<link rel="canonical" href="{data.frame.origin}/welcome" />
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="OpenQuire" />
	<meta property="og:title" content={TITLE} />
	<meta property="og:description" content={SUMMARY} />
	<meta property="og:image" content="{data.frame.origin}/landing/workspace.png" />
	<meta property="og:url" content="{data.frame.origin}/welcome" />
	<meta name="twitter:card" content="summary_large_image" />
</svelte:head>

<div class="landing">
	<header class="mx-auto flex max-w-5xl items-center justify-between gap-2 px-4 py-4">
		<p class="flex items-center gap-2 font-story text-lg font-semibold text-brand sm:text-xl"><Logo size={26} />OpenQuire</p>
		<PublicNav />
	</header>

	<main>
		<section class="hero mx-auto max-w-3xl px-4 pt-10 pb-14 text-center sm:pt-16 sm:pb-20">
			<h1 class="font-story text-[2.1rem] leading-[1.12] font-semibold tracking-tight text-balance sm:text-5xl">Chapter thirty should remember chapter one.</h1>
			<p class="lede mx-auto mt-6 max-w-2xl font-story text-lg leading-relaxed text-pretty sm:text-xl">
				OpenQuire is a writing desk for long fiction with a model. Your characters, notes and plan go into every request, a second model reads each chapter against everything written so far, and nothing changes without your click.
			</p>
			<div class="ways mt-10 grid gap-8 sm:grid-cols-2 sm:gap-10">
				<div class="way flex flex-col items-center gap-3">
					<Button href="/signin" class="h-11 px-6 text-base">Try it</Button>
					<p class="text-sm leading-relaxed text-muted-foreground">
						{tryLine(data.trial)}
					</p>
				</div>
				<div class="way flex flex-col items-center gap-3">
					<Button href={data.frame.repository} variant="outline" class="h-11 px-6 text-base">Install it yourself</Button>
					<p class="text-sm leading-relaxed text-muted-foreground">Open source, AGPL-3.0. Runs on your own machine with your own models.</p>
				</div>
			</div>
		</section>

		<section class="mx-auto flex max-w-4xl flex-col gap-16 px-4 pb-16 sm:gap-20" aria-label="What it looks like">
			{#each SHOTS as shot (shot.file)}
				<figure class="shot">
					<figcaption class="mb-4">
						<h2 class="font-story text-2xl font-semibold">{shot.heading}</h2>
						<p class="mt-1 text-muted-foreground">{shot.text}</p>
					</figcaption>
					<a class="block" href="/landing/{shot.file}.png">
						<img class="w-full rounded-lg border border-border bg-card shadow-sm" src="/landing/{shot.file}.png" width="1600" height="1000" alt={shot.alt} loading="lazy" decoding="async" />
					</a>
				</figure>
			{/each}
		</section>

		<section class="mx-auto max-w-4xl px-4 pb-20" aria-labelledby="tavern-heading">
			<h2 id="tavern-heading" class="font-story text-2xl font-semibold">Coming from SillyTavern?</h2>
			<p class="mt-5 max-w-2xl font-story text-lg leading-relaxed">
				SillyTavern is built for chat. OpenQuire is built for chapters. Bring your character cards as they are, and the chapters you already wrote in a chat, and keep writing as a book: a guide for each chapter, an editor that catches the parcel she already put down, and a story you can export as one file.
			</p>
		</section>

		<section class="know mx-auto max-w-4xl px-4 pb-20">
			<h2 class="font-story text-2xl font-semibold">What you should know</h2>
			<ul class="mt-5 grid max-w-2xl gap-4 font-story text-lg leading-relaxed">
				<li>Your stories are yours and not public. We never publish or train on them. We may check what is stored here to keep illegal content out; for full privacy, install it yourself.</li>
				<li>No subscription and no payments. You pay your own model provider, or nothing.</li>
				<li>Download everything or delete your account at any time.</li>
			</ul>
		</section>

		{#if data.posts.length > 0}
			<section class="mx-auto max-w-4xl px-4 pb-20" aria-labelledby="blog-heading">
				<div class="flex items-baseline justify-between gap-4">
					<h2 id="blog-heading" class="font-story text-2xl font-semibold">From the blog</h2>
					<a class="all-posts text-sm font-medium whitespace-nowrap" href="/blog">All posts →</a>
				</div>
				<ul class="mt-2 grid max-w-3xl">
					{#each data.posts as post (post.slug)}
						<li class="border-t border-border py-6 first:border-t-0"><PostTeaser {post} heading="h3" /></li>
					{/each}
				</ul>
			</section>
		{/if}
	</main>

	<PublicFooter />
</div>

<style>
	.lede {
		color: color-mix(in oklch, var(--foreground), var(--background) 18%);
	}
	.all-posts {
		color: var(--brand);
		text-underline-offset: 4px;
	}
	.know li {
		position: relative;
		padding-left: 1.5rem;
	}
	.know li::before {
		content: '';
		position: absolute;
		left: 0.15rem;
		top: 0.7em;
		width: 0.4rem;
		height: 0.4rem;
		border-radius: 9999px;
		background: var(--brand);
	}
</style>
