<script lang="ts">
	import BookOpenIcon from '@lucide/svelte/icons/book-open';
	import FileUpIcon from '@lucide/svelte/icons/file-up';
	import MapIcon from '@lucide/svelte/icons/map';
	import NotebookPenIcon from '@lucide/svelte/icons/notebook-pen';
	import PenLineIcon from '@lucide/svelte/icons/pen-line';
	import RouteIcon from '@lucide/svelte/icons/route';
	import SettingsIcon from '@lucide/svelte/icons/settings';
	import SpellCheckIcon from '@lucide/svelte/icons/spell-check';
	import UsersIcon from '@lucide/svelte/icons/users';

	type Key = 'write' | 'plan' | 'notes' | 'cast' | 'map' | 'writer' | 'editor' | 'import' | 'settings';
	type Item = { key: Key; label: string; href: string; icon: typeof BookOpenIcon };
	type Props = {
		storyId: number;
		/** The item of the page being shown; null on a page the rail has no item for (the trash). */
		current: Key | null;
	};

	/**
	 * The slim rail down the left of every story page: Write, Plan, Notes, Cast and Map, then Writer and Editor (the story's
	 * model settings, where older chapters are also set to go as summaries), then (pushed to the end) Import and Settings. Each item is an icon above a short label; the current one is on a muted pill and has aria-current="page".
	 * Under 1000px the rail is a row (the shell places it under the top bar).
	 */
	let { storyId, current }: Props = $props();

	const top: Item[] = $derived([
		{ key: 'write', label: 'Write', href: `/stories/${storyId}`, icon: BookOpenIcon },
		{ key: 'plan', label: 'Plan', href: `/stories/${storyId}/plan`, icon: RouteIcon },
		{ key: 'notes', label: 'Notes', href: `/stories/${storyId}/notes`, icon: NotebookPenIcon },
		{ key: 'cast', label: 'Cast', href: `/stories/${storyId}/cast`, icon: UsersIcon },
		{ key: 'map', label: 'Map', href: `/stories/${storyId}/map`, icon: MapIcon },
		{ key: 'writer', label: 'Writer', href: `/stories/${storyId}/writer`, icon: PenLineIcon },
		{ key: 'editor', label: 'Editor', href: `/stories/${storyId}/editor`, icon: SpellCheckIcon }
	]);
	const bottom: Item[] = $derived([
		{ key: 'import', label: 'Import', href: `/stories/${storyId}/import`, icon: FileUpIcon },
		{ key: 'settings', label: 'Settings', href: `/stories/${storyId}/settings`, icon: SettingsIcon }
	]);
</script>

{#snippet links(items: Item[])}
	{#each items as item (item.key)}
		<a class="rail-link nav-pill" href={item.href} aria-current={current === item.key ? 'page' : undefined}>
			<item.icon size={20} aria-hidden="true" />
			<span>{item.label}</span>
		</a>
	{/each}
{/snippet}

<nav class="rail" data-rail aria-label="Story">
	{@render links(top)}
	<span class="rail-gap" aria-hidden="true"></span>
	{@render links(bottom)}
</nav>

<style>
	.rail {
		display: flex;
		flex-direction: row;
		align-items: center;
		gap: 0.125rem;
		overflow-x: auto;
	}
	.rail-gap {
		flex: 1;
	}
	.rail-link {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.3rem;
		padding: 0.55rem 0.25rem 0.5rem;
		font-size: 0.6875rem;
		line-height: 1;
	}
	@media (min-width: 1000px) {
		.rail {
			flex-direction: column;
			align-items: stretch;
			gap: 0.25rem;
			overflow-x: visible;
			height: 100%;
		}
	}
</style>
