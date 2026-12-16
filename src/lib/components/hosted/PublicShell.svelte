<script lang="ts">
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import Logo from '#lib/components/Logo.svelte';
	import PublicFooter from './PublicFooter.svelte';
	import PublicNav from './PublicNav.svelte';
	import { frameOf } from './frame';

	/**
	 * The frame of a public reading page (the legal texts, the blog): the logo linking to the landing page (or to the
	 * Stories page when signed in) with the public nav, the page itself, and the footer. What they show comes from the
	 * public frame in the page data.
	 */
	let { children }: { children: Snippet } = $props();
	const signedIn = $derived(frameOf(page.data).signedIn);
</script>

<div class="public-shell">
	<header class="mx-auto flex max-w-3xl items-center justify-between gap-2 px-4 py-4">
		<a class="flex items-center gap-2 font-story text-lg font-semibold text-brand no-underline sm:text-xl" href={signedIn ? '/' : '/welcome'}><Logo />OpenQuire</a>
		<PublicNav />
	</header>
	{@render children()}
	<PublicFooter />
</div>
