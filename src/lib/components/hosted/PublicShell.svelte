<script lang="ts">
	import type { Snippet } from 'svelte';
	import Logo from '#lib/components/Logo.svelte';
	import PublicFooter from './PublicFooter.svelte';
	import PublicNav from './PublicNav.svelte';

	/**
	 * The frame of a public reading page (the legal texts, the blog): the logo linking to the landing page (or to the
	 * Stories page when signed in) with the public nav, the page itself, and the footer.
	 */
	let { signedIn, blog = false, contact, repository, children }: { signedIn: boolean; blog?: boolean; contact: string; repository: string; children: Snippet } = $props();
</script>

<div class="public-shell">
	<header class="mx-auto flex max-w-3xl items-center justify-between gap-2 px-4 py-4">
		<a class="flex items-center gap-2 font-story text-lg font-semibold text-brand no-underline sm:text-xl" href={signedIn ? '/' : '/welcome'}><Logo />OpenQuire</a>
		<PublicNav {signedIn} {blog} />
	</header>
	{@render children()}
	<PublicFooter {contact} {repository} {blog} />
</div>
