<script lang="ts">
	import BookOpenIcon from '@lucide/svelte/icons/book-open';
	import FileUpIcon from '@lucide/svelte/icons/file-up';
	import NotebookPenIcon from '@lucide/svelte/icons/notebook-pen';
	import RouteIcon from '@lucide/svelte/icons/route';
	import SettingsIcon from '@lucide/svelte/icons/settings';
	import UsersIcon from '@lucide/svelte/icons/users';

	type Props = {
		storyId: number;
		/** The item of the page being shown; null on a page the rail has no item for (the trash). */
		current: 'write' | 'plan' | 'notes' | 'cast' | 'import' | 'settings' | null;
	};

	/**
	 * The slim rail down the left of every story page: Write, Plan, Notes and Cast, then (pushed to the end) Import and
	 * Settings. Each item is an icon above a short label; the current one is on a muted pill and has aria-current="page".
	 * Under 1000px the rail is a row (the shell places it under the top bar).
	 */
	let { storyId, current }: Props = $props();

	const top = $derived([
		{ key: 'write', label: 'Write', href: `/stories/${storyId}`, icon: BookOpenIcon },
		{ key: 'plan', label: 'Plan', href: `/stories/${storyId}/plan`, icon: RouteIcon },
		{ key: 'notes', label: 'Notes', href: `/stories/${storyId}/notes`, icon: NotebookPenIcon },
		{ key: 'cast', label: 'Cast', href: `/stories/${storyId}/cast`, icon: UsersIcon }
	] as const);
	const bottom = $derived([
		{ key: 'import', label: 'Import', href: `/stories/${storyId}/import`, icon: FileUpIcon },
		{ key: 'settings', label: 'Settings', href: `/stories/${storyId}/settings`, icon: SettingsIcon }
	] as const);
</script>

<nav class="rail" data-rail aria-label="Story">
	{#each top as item (item.key)}
		<a class="rail-link" href={item.href} aria-current={current === item.key ? 'page' : undefined}>
			<item.icon size={20} aria-hidden="true" />
			<span>{item.label}</span>
		</a>
	{/each}
	<span class="rail-gap" aria-hidden="true"></span>
	{#each bottom as item (item.key)}
		<a class="rail-link" href={item.href} aria-current={current === item.key ? 'page' : undefined}>
			<item.icon size={20} aria-hidden="true" />
			<span>{item.label}</span>
		</a>
	{/each}
</nav>

<style>
	.rail {
		display: flex;
		flex-direction: row;
		align-items: center;
		gap: 0.25rem;
		overflow-x: auto;
	}
	.rail-gap {
		flex: 1;
	}
	.rail-link {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.25rem;
		padding: 0.5rem 0.25rem;
		border-radius: var(--radius);
		color: var(--muted-foreground);
		font-size: 0.6875rem;
		line-height: 1;
		text-decoration: none;
	}
	.rail-link:hover {
		color: var(--foreground);
		background: var(--muted);
	}
	.rail-link[aria-current='page'] {
		color: var(--foreground);
		background: var(--muted);
		font-weight: 600;
	}
	@media (min-width: 1000px) {
		.rail {
			flex-direction: column;
			align-items: stretch;
			overflow-x: visible;
			height: 100%;
		}
	}
</style>
