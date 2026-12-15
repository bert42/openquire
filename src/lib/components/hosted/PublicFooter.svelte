<script lang="ts">
	/**
	 * The footer of the public pages (landing, Terms, Privacy, sign-in, blog): the blog when there is one, the two legal
	 * texts, where to report abuse and the source code.
	 */
	let { contact, repository, blog = false }: { contact: string; repository: string; blog?: boolean } = $props();
</script>

<footer class="public-footer mx-auto flex max-w-4xl flex-wrap justify-center gap-x-6 gap-y-2 border-t border-border px-4 py-8 text-sm text-muted-foreground">
	{#if blog}<a href="/blog">Blog</a>{/if}
	<a href="/terms">Terms</a>
	<a href="/privacy">Privacy</a>
	<a href="mailto:{contact}">Report abuse</a>
	<a href={repository}>Source code</a>
</footer>

<style>
	.public-footer a {
		color: inherit;
		text-decoration: none;
	}
	.public-footer a:hover,
	.public-footer a:focus-visible {
		color: var(--foreground);
		text-decoration: underline;
		text-underline-offset: 3px;
	}
</style>
