<script lang="ts">
	import PostIcon from '#lib/components/hosted/PostIcon.svelte';
	import PostTeaser from '#lib/components/hosted/PostTeaser.svelte';
	import Prose from '#lib/components/hosted/Prose.svelte';
	import PublicShell from '#lib/components/hosted/PublicShell.svelte';
	import { longDate } from '#lib/components/hosted/dates';
	import { Button } from '#lib/components/ui/button/index';
	import type { PageProps } from './$types';

	/**
	 * A blog article (hosted): title, date (and when it was updated), reading time, the text, then a way into the app and
	 * up to three other posts. The head carries the canonical address, link-preview tags and the BlogPosting JSON-LD
	 * (built and escaped on the server).
	 */
	let { data }: PageProps = $props();
	const post = $derived(data.post);
	const url = $derived(`${data.origin}/blog/${post.slug}`);
</script>

<svelte:head>
	<title>{post.title} · OpenQuire</title>
	<meta name="description" content={post.description} />
	<link rel="canonical" href={url} />
	<link rel="alternate" type="application/rss+xml" title="OpenQuire blog" href="{data.origin}/blog/feed.xml" />
	<meta property="og:type" content="article" />
	<meta property="og:site_name" content="OpenQuire" />
	<meta property="og:title" content={post.title} />
	<meta property="og:description" content={post.description} />
	<meta property="og:url" content={url} />
	<meta property="og:image" content={data.image} />
	<meta property="article:published_time" content={post.date} />
	{#if post.updated}<meta property="article:modified_time" content={post.updated} />{/if}
	<meta name="twitter:card" content="summary_large_image" />
	{@html data.jsonLd}
</svelte:head>

<PublicShell signedIn={data.signedIn} blog contact={data.contact} repository={data.repository}>
	<main class="mx-auto max-w-3xl px-4 pt-6 pb-20 sm:pt-10">
		<article>
			<header class="mb-8">
				<p class="text-sm"><a class="back" href="/blog">← Blog</a></p>
				<div class="mt-6"><PostIcon name={post.icon} size="lg" /></div>
				<h1 class="mt-4 font-story text-[2rem] leading-[1.15] font-semibold tracking-tight text-balance sm:text-[2.6rem]">{post.title}</h1>
				<p class="meta mt-4 text-sm text-muted-foreground">
					<span><time datetime={post.date}>{longDate(post.date)}</time></span>
					{#if post.updated}<span>Updated <time datetime={post.updated}>{longDate(post.updated)}</time></span>{/if}
					<span>{post.minutes} min read</span>
				</p>
			</header>
			<Prose html={post.html} />
		</article>

		<aside class="try mt-14 rounded-lg border border-border bg-card px-6 py-7 sm:px-8" aria-labelledby="try-heading">
			<h2 id="try-heading" class="font-story text-2xl font-semibold">Try OpenQuire</h2>
			<p class="mt-2 max-w-xl font-story text-[1.0625rem] leading-relaxed">
				OpenQuire keeps your characters, notes and plan in front of the model, so chapter thirty still remembers chapter one.
			</p>
			<div class="mt-5">
				{#if data.signedIn}
					<Button href="/">Open OpenQuire</Button>
				{:else}
					<Button href="/signin">Try it</Button>
				{/if}
			</div>
		</aside>

		{#if data.others.length > 0}
			<nav class="mt-16" aria-labelledby="more-heading">
				<h2 id="more-heading" class="text-sm font-semibold tracking-wide text-muted-foreground uppercase">More from the blog</h2>
				<ul class="mt-4 grid">
					{#each data.others as other (other.slug)}
						<li class="border-t border-border py-6"><PostTeaser post={other} heading="h3" /></li>
					{/each}
				</ul>
			</nav>
		{/if}
	</main>
</PublicShell>

<style>
	/* The pieces never break inside; a dot goes between them. */
	.meta {
		display: flex;
		flex-wrap: wrap;
	}
	.meta span {
		white-space: nowrap;
	}
	.meta span:not(:last-child)::after {
		content: '·';
		margin: 0 0.4em;
	}
	.back {
		color: var(--muted-foreground);
		text-decoration: none;
	}
	.back:hover,
	.back:focus-visible {
		color: var(--foreground);
		text-decoration: underline;
		text-underline-offset: 3px;
	}
</style>
