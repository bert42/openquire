<script lang="ts" module>
	/** The two tabs of the story page's right panel. */
	export type PanelTab = 'ideas' | 'chapters';

	/** The mounted panel's way to open a tab (null while none is mounted). */
	let opener: ((tab: PanelTab) => void) | null = null;

	/**
	 * Opens a tab of the story page's right panel from elsewhere on the page (e.g. saving a selection to the pad opens
	 * Ideas). Does nothing when the panel is not mounted.
	 * @param tab the tab to open
	 */
	export function show(tab: PanelTab): void {
		opener?.(tab);
	}
</script>

<script lang="ts">
	import { onMount, type Snippet } from 'svelte';

	type Props = { ideas: Snippet; chapters: Snippet };

	/**
	 * The story page's right side: one panel with two tabs, Ideas and Chapters. Both panels stay mounted (the inactive one
	 * is hidden), so the idea pad's pending autosave and the storyline's drag state survive a tab switch. The open tab is
	 * kept in localStorage and read after mount.
	 */
	let { ideas, chapters }: Props = $props();

	const KEY = 'openquire:panel-tab';
	const TABS: { id: PanelTab; label: string }[] = [
		{ id: 'ideas', label: 'Ideas' },
		{ id: 'chapters', label: 'Chapters' },
	];

	let tab = $state<PanelTab>('ideas');

	/**
	 * Opens a tab and remembers it.
	 * @param next the tab to open
	 */
	function open(next: PanelTab): void {
		tab = next;
		try {
			localStorage.setItem(KEY, next);
		} catch {
			// storage is not available: the choice just does not last
		}
	}

	/**
	 * Arrow keys, Home and End move between the tabs.
	 * @param e the key press on a tab
	 */
	function onkeydown(e: KeyboardEvent): void {
		const at = TABS.findIndex((t) => t.id === tab);
		const to = e.key === 'ArrowRight' ? (at + 1) % TABS.length : e.key === 'ArrowLeft' ? (at + TABS.length - 1) % TABS.length : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : -1;
		if (to < 0) return;
		e.preventDefault();
		open(TABS[to]!.id);
		document.getElementById(`panel-tab-${TABS[to]!.id}`)?.focus();
	}

	onMount(() => {
		try {
			const saved = localStorage.getItem(KEY);
			if (saved === 'ideas' || saved === 'chapters') tab = saved;
		} catch {
			// storage is not available: start on Ideas
		}
		opener = open;
		return () => {
			if (opener === open) opener = null;
		};
	});
</script>

<div class="work-panel" data-panel>
	<div class="tabs" role="tablist" aria-label="Story panel">
		{#each TABS as t (t.id)}
			<button
				type="button"
				role="tab"
				id="panel-tab-{t.id}"
				class="tab"
				data-tab={t.id}
				aria-selected={tab === t.id}
				aria-controls="panel-{t.id}"
				tabindex={tab === t.id ? 0 : -1}
				onclick={() => open(t.id)}
				{onkeydown}>{t.label}</button
			>
		{/each}
	</div>
	<div class="body" role="tabpanel" id="panel-ideas" aria-labelledby="panel-tab-ideas" hidden={tab !== 'ideas'}>{@render ideas()}</div>
	<div class="body" role="tabpanel" id="panel-chapters" aria-labelledby="panel-tab-chapters" hidden={tab !== 'chapters'}>{@render chapters()}</div>
</div>

<style>
	.work-panel {
		display: flex;
		flex-direction: column;
		min-height: 0;
		height: 100%;
		background: var(--card);
		color: var(--card-foreground);
	}
	.tabs {
		display: flex;
		gap: 0.25rem;
		padding: 0.5rem 1rem 0;
		border-bottom: 1px solid var(--border);
	}
	.tab {
		padding: 0.4rem 0.75rem;
		margin-bottom: -1px;
		border: 0;
		border-bottom: 2px solid transparent;
		background: transparent;
		color: var(--muted-foreground);
		font-size: 0.875rem;
		cursor: pointer;
	}
	.tab:hover {
		color: var(--foreground);
	}
	.tab[aria-selected='true'] {
		color: var(--foreground);
		font-weight: 600;
		border-bottom-color: var(--brand);
	}
	.body {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		scrollbar-width: thin;
		padding: 1rem;
		display: flex;
		flex-direction: column;
		gap: 1rem;
	}
	.body[hidden] {
		display: none;
	}
</style>
