<script lang="ts">
	import type { Snippet } from 'svelte';
	import Shell from '#lib/components/Shell.svelte';
	import { Button } from '#lib/components/ui/button/index';
	import { page } from '$app/state';

	/** The Settings frame: the title and the tab row; each tab is its own address. */
	let { children }: { children: Snippet } = $props();

	const TABS = [
		{ href: '/settings/connections', label: 'Connections' },
		{ href: '/settings/writer', label: 'Writer' },
		{ href: '/settings/editor', label: 'Editor' },
		{ href: '/settings/pictures', label: 'Pictures' },
	];

	/**
	 * Arrow Left/Right move focus between the tabs (Tab moves on to the page); Enter then opens the focused one.
	 * @param e the keydown on the tab list
	 */
	function moveFocus(e: KeyboardEvent): void {
		if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
		const links = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLAnchorElement>('a[role="tab"]')];
		const at = links.indexOf(document.activeElement as HTMLAnchorElement);
		if (at === -1) return;
		e.preventDefault();
		links[(at + (e.key === 'ArrowRight' ? 1 : links.length - 1)) % links.length]!.focus();
	}
</script>

<svelte:head><title>Settings · OpenQuire</title></svelte:head>

<Shell section="settings">
	{#snippet left()}
		<Button variant="outline" class="w-full" href="/">← Stories</Button>
	{/snippet}
	{#snippet center()}
		<div class="settings mx-auto grid max-w-3xl gap-4">
			<h1 class="font-story text-2xl font-semibold leading-tight">Settings</h1>
			<div class="settings-tabs" role="tablist" aria-label="Settings" tabindex="0" onkeydown={moveFocus}>
				{#each TABS as tab (tab.href)}
					<a role="tab" href={tab.href} aria-current={page.url.pathname === tab.href ? 'page' : undefined}>{tab.label}</a>
				{/each}
			</div>
			{@render children()}
		</div>
	{/snippet}
</Shell>

<style>
	.settings-tabs {
		display: flex;
		gap: 0.25rem;
		border-bottom: 1px solid var(--border);
	}
	.settings-tabs a {
		padding: 0.4rem 0.75rem;
		margin-bottom: -1px;
		border-bottom: 2px solid transparent;
		color: var(--muted-foreground);
		font-size: 0.925rem;
		text-decoration: none;
	}
	.settings-tabs a:hover {
		color: var(--foreground);
	}
	.settings-tabs a[aria-current='page'] {
		border-bottom-color: var(--brand);
		color: var(--foreground);
		font-weight: 600;
	}
	.settings-tabs a:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
		border-radius: var(--radius);
	}
</style>
