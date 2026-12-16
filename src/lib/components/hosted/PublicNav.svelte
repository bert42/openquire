<script lang="ts">
	import BookOpenIcon from '@lucide/svelte/icons/book-open';
	import { page } from '$app/state';
	import ThemeToggle from '#lib/components/ThemeToggle.svelte';
	import { Button } from '#lib/components/ui/button/index';
	import { frameOf } from './frame';

	/**
	 * The right-hand end of a public page's header: the Blog link (with a small book) when the site has a blog; for a visitor, a plain
	 * "Sign in" link and a "Create account" button (both lead to the one sign-in form, which makes an account for an
	 * address that has none); for a signed-in visitor, a single "Open OpenQuire" link to the Stories page. The theme
	 * toggle sits last. Both come from the public frame in the page data.
	 */
	const signedIn = $derived(frameOf(page.data).signedIn);
	const blog = $derived(frameOf(page.data).blog);
	const LINK = 'px-1 text-sm sm:px-2 font-medium whitespace-nowrap text-foreground underline-offset-4 hover:underline';
</script>

<nav class="flex items-center gap-1 sm:gap-2" aria-label="Account">
	{#if blog}
		<a class="{LINK} inline-flex items-center gap-1.5" href="/blog"><BookOpenIcon size={16} class="text-brand" aria-hidden="true" />Blog</a>
	{/if}
	{#if signedIn}
		<a class={LINK} href="/">Open OpenQuire</a>
	{:else}
		<!-- with the Blog link there is no room for both on a phone: the button leads to the same form -->
		<a class="{LINK} {blog ? 'hidden sm:inline' : ''}" href="/signin">Sign in</a>
		<Button href="/signin" size="sm" class="whitespace-nowrap">Create account</Button>
	{/if}
	<ThemeToggle />
</nav>
