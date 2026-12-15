<script lang="ts">
	import { longDate } from './dates';

	/** A post in a list (the blog's list, "More from the blog"): its title as a link, its date and reading time, its description. */
	let { post, heading = 'h2' }: { post: { slug: string; title: string; description: string; date: string; minutes: number }; heading?: 'h2' | 'h3' } = $props();
</script>

<article class="teaser">
	<svelte:element this={heading} class="font-story text-xl leading-snug font-semibold text-balance sm:text-2xl">
		<a class="title" href="/blog/{post.slug}">{post.title}</a>
	</svelte:element>
	<p class="mt-1.5 text-sm text-muted-foreground"><time datetime={post.date}>{longDate(post.date)}</time> · {post.minutes} min read</p>
	<p class="mt-2 font-story text-[1.0625rem] leading-relaxed text-pretty">{post.description}</p>
</article>

<style>
	.title {
		color: inherit;
		text-decoration: none;
	}
	.title:hover,
	.title:focus-visible {
		color: var(--brand);
		text-decoration: underline;
		text-underline-offset: 4px;
		text-decoration-thickness: 1px;
	}
</style>
