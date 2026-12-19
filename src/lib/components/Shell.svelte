<script lang="ts">
	import type { Snippet } from 'svelte';
	import BookOpenIcon from '@lucide/svelte/icons/book-open';
	import UserIcon from '@lucide/svelte/icons/user';
	import { page as current } from '$app/state';
	import GuideRing from './guide/GuideRing.svelte';
	import Logo from './Logo.svelte';
	import ModelActivity from './ModelActivity.svelte';
	import ThemeToggle from './ThemeToggle.svelte';

	type Props = {
		/** The section the page belongs to; its link in the top bar is marked current. */
		section?: 'stories' | 'characters' | 'settings';
		/** Inside a story: its title, linked to the story's Workspace. */
		story?: { id: number; title: string };
		/** The page's own name, shown after the story title. */
		page?: string;
		left?: Snippet;
		/** A story page's rail: the first column becomes 64px wide and `left` is not shown. */
		rail?: Snippet;
		/** Makes the right column 400px wide (300px otherwise). */
		wideRight?: boolean;
		center: Snippet;
		right?: Snippet;
	};

	/**
	 * Three-column page shell: a top bar with the brand, Stories and Settings, the trail (story › page) and the theme
	 * toggle, with the model activity before it (and, signed in on the hosted site, the Blog link when the site has posts
	 * and the address linking to the account page); then left (or the story rail), centre and right columns.
	 */
	let { section, story, page, left, rail, wideRight, center, right }: Props = $props();

	const account = $derived(current.data.account ?? null);
	const blog = $derived(current.data.blog === true);
</script>

<GuideRing />
<header class="topbar flex items-center justify-between gap-4 border-b border-border bg-card px-4 py-2">
	<div class="flex min-w-0 items-center gap-3">
		<a class="brand flex items-center gap-2 font-story text-lg font-semibold text-brand no-underline" href="/" aria-label="OpenQuire"><Logo /><span class="brand-name">OpenQuire</span></a>
		<nav class="top-nav flex items-center gap-1 text-sm" aria-label="Main">
			<a class="top-nav-link" href="/" aria-current={section === 'stories' ? 'page' : undefined}>Stories</a>
			<a class="top-nav-link" href="/characters" aria-current={section === 'characters' ? 'page' : undefined}>Characters</a>
			<a class="top-nav-link" href="/settings" aria-current={section === 'settings' ? 'page' : undefined}>Settings</a>
		</nav>
		{#if story || page}
			<span class="crumb-sep text-sm text-muted-foreground" aria-hidden="true">›</span>
			<span class="crumb min-w-0 truncate text-sm text-muted-foreground" data-crumb>
				{#if story}<a class="story-link" href="/stories/{story.id}">{story.title}</a>{/if}{#if story && page}{' › '}{/if}{#if page}{page}{/if}
			</span>
		{/if}
	</div>
	<div class="flex items-center gap-3">
		<ModelActivity />
		{#if blog}<a class="top-nav-link inline-flex items-center gap-1.5 text-sm" href="/blog" data-blog-link><BookOpenIcon size={15} aria-hidden="true" />Blog</a>{/if}
		{#if account}<a class="top-nav-link account-link text-sm" href="/account" data-account aria-label="Account: {account.email}" title={account.email}><UserIcon class="account-icon" size={17} aria-hidden="true" /><span class="account-email truncate">{account.email}</span></a>{/if}
		<ThemeToggle />
	</div>
</header>
<main class="shell-columns" class:no-left={!left && !rail} class:has-rail={!!rail} class:no-right={!right} class:wide-right={wideRight}>
	{#if rail}<aside class="col-rail">{@render rail()}</aside>{:else if left}<aside class="col-left" id="left">{@render left()}</aside>{/if}
	<section class="col-center" id="center">{@render center()}</section>
	{#if right}<aside class="col-right" id="right">{@render right()}</aside>{/if}
</main>

<style>
	.top-nav-link {
		padding: 0.25rem 0.5rem;
		border-radius: var(--radius);
		color: var(--muted-foreground);
		text-decoration: none;
	}
	.top-nav-link:hover {
		color: var(--foreground);
		background: var(--muted);
	}
	.top-nav-link[aria-current='page'] {
		color: var(--foreground);
		font-weight: 600;
	}
	.account-link {
		display: inline-flex;
		min-width: 0;
		max-width: 16rem;
	}
	.account-link :global(.account-icon) {
		display: none;
	}
	.topbar > div:last-child {
		flex-shrink: 0;
	}
	/* A phone: the bar keeps the logo, the three sections and small marks; the trail, the brand's name, the address and
	   the words "model idle" give way (a run at work still says what it does). */
	@media (max-width: 640px) {
		.topbar {
			gap: 0.5rem;
			padding-inline: 0.5rem;
		}
		.brand-name,
		.crumb,
		.crumb-sep,
		.account-email,
		.topbar :global(.model-activity .idle-text),
		.topbar :global([data-blog-link]) {
			display: none;
		}
		.account-link :global(.account-icon) {
			display: block;
		}
		.top-nav-link {
			padding-inline: 0.35rem;
		}
	}
	.story-link {
		color: inherit;
		text-decoration: underline;
		text-decoration-color: var(--border);
		text-underline-offset: 2px;
	}
	.story-link:hover {
		text-decoration-color: currentColor;
	}
</style>
