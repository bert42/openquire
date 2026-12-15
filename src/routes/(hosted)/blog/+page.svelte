<script lang="ts">
	import PostTeaser from '#lib/components/hosted/PostTeaser.svelte';
	import PublicShell from '#lib/components/hosted/PublicShell.svelte';
	import type { PageProps } from './$types';

	/** The blog's list (hosted): every published post, newest first, with its date, reading time and description. */
	let { data }: PageProps = $props();
	const TITLE = 'Blog · OpenQuire';
</script>

<svelte:head>
	<title>{TITLE}</title>
	<meta name="description" content={data.description} />
	<link rel="canonical" href="{data.origin}/blog" />
	<link rel="alternate" type="application/rss+xml" title="OpenQuire blog" href="{data.origin}/blog/feed.xml" />
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="OpenQuire" />
	<meta property="og:title" content={TITLE} />
	<meta property="og:description" content={data.description} />
	<meta property="og:url" content="{data.origin}/blog" />
	<meta property="og:image" content={data.image} />
	<meta name="twitter:card" content="summary_large_image" />
</svelte:head>

<PublicShell signedIn={data.signedIn} blog contact={data.contact} repository={data.repository}>
	<main class="mx-auto max-w-3xl px-4 pt-6 pb-20 sm:pt-10">
		<h1 class="font-story text-[2rem] leading-tight font-semibold sm:text-[2.5rem]">Blog</h1>
		<p class="mt-3 max-w-2xl font-story text-lg leading-relaxed text-muted-foreground">{data.description}</p>
		{#if data.posts.length === 0}
			<p class="mt-12 text-muted-foreground">Nothing here yet.</p>
		{:else}
			<ol class="mt-10 grid">
				{#each data.posts as post (post.slug)}
					<li class="border-t border-border py-8 first:border-t-0 first:pt-2"><PostTeaser {post} /></li>
				{/each}
			</ol>
		{/if}
		<p class="mt-6 border-t border-border pt-6 text-sm text-muted-foreground"><a class="feed" href="/blog/feed.xml">RSS feed</a></p>
	</main>
</PublicShell>

<style>
	.feed {
		color: inherit;
		text-underline-offset: 3px;
	}
	.feed:hover {
		color: var(--foreground);
	}
</style>
