<script lang="ts">
	import { deserialize } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import { dndzone, TRIGGERS, type DndEvent } from 'svelte-dnd-action';
	import * as Card from '#lib/components/ui/card/index';
	import { Button } from '#lib/components/ui/button/index';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import { toast } from '#lib/client/toast';
	import { refusalIn, type WorkbenchScope } from '#lib/results/scopes';
	import ChapterRow from './ChapterRow.svelte';

	type Props = {
		storyId: number;
		/** rework: the chapter has an open rework (its row carries a "reworking" badge). */
		chapters: { id: number; title: string; rework?: boolean }[];
		/** The highlighted chapter: the one the page shows, or on the story page the latest accepted. */
		currentId?: number | null;
		/** No Card frame: a small heading and the content, for the story page's right panel. */
		bare?: boolean;
	};

	/**
	 * The right-column storyline card: the chapters in order with their actions (or an empty state pointing to Import),
	 * Export HTML, and links to the export preview and the trash. A refused move or delete shows under the list. With `bare` there is no Card, only a small heading.
	 * Chapters can also be dragged into a new order, with the mouse or from the keyboard (Space, arrows, Space): the
	 * drop shows at once and is saved through the story page's moveTo action; a refused drop snaps back with a toast.
	 */
	let { storyId, chapters, currentId = null, bare = false }: Props = $props();

	type Chapter = Props['chapters'][number];

	/** The chapter ids of an order, comma-joined, to compare two orders. */
	const order = (list: Chapter[]): string => list.map((c) => c.id).join(',');

	/** The order shown: the server's, or while a drag is saved the dropped one (optimistic). */
	let items = $state<Chapter[]>(untrack(() => chapters));

	/** True from the start of a drag to its drop: the server's order must not replace the list under the pointer. */
	let dragging = false;
	/** The last order that is not provisional (the server's, or the last drop), to tell whether a drop moved anything. */
	let settled = untrack(() => order(chapters));
	/** Moves not yet saved; the server's order is taken over only when none is left and no drag is under way. */
	let pending = 0;
	let saving: Promise<void> = Promise.resolve();
	// Reconcile with the server's copy whenever the page's data is re-read (an autosave elsewhere on the page, say).
	$effect.pre(() => {
		const fresh = chapters;
		if (pending === 0 && !dragging) show(fresh);
	});

	/** Shows an order that is not provisional. */
	function show(list: Chapter[]): void {
		items = list;
		settled = order(list);
	}

	/** While dragging: follow the library's provisional order. */
	function consider(e: CustomEvent<DndEvent<Chapter>>): void {
		// a keyboard drag ends with a consider (its moves were each finalized already)
		dragging = e.detail.info.trigger !== TRIGGERS.DRAG_STOPPED;
		items = e.detail.items;
	}

	/** A drop (or each keyboard step): show the new order at once and save the move, if the order changed. */
	function finalize(e: CustomEvent<DndEvent<Chapter>>): void {
		dragging = false;
		const was = settled;
		show(e.detail.items);
		if (settled === was) return;
		const id = Number(e.detail.info.id);
		const position = items.findIndex((c) => c.id === id) + 1;
		if (position < 1) return;
		pending++;
		saving = saving.then(() => save(id, position));
	}

	/**
	 * Posts one move to the story page's moveTo action (from whichever page shows the storyline). On success the page's
	 * data is re-read; a refusal puts the server's order back and says why in a toast.
	 * @param id the moved chapter
	 * @param position its new 1-based place
	 */
	async function save(id: number, position: number): Promise<void> {
		let error: string | null = null;
		try {
			const body = new FormData();
			body.set('id', String(id));
			body.set('position', String(position));
			const res = await fetch(`/stories/${storyId}?/moveTo`, { method: 'POST', body, headers: { 'x-sveltekit-action': 'true', accept: 'application/json' } });
			const result = deserialize(await res.text());
			if (result.type === 'failure') error = (result.data as { error?: string } | undefined)?.error || `The request failed (status ${result.status}).`;
			else if (result.type === 'error') error = 'Something went wrong.';
		} catch {
			error = 'Something went wrong.';
		}
		if (error === null) await invalidateAll().catch(() => {});
		pending--;
		// the server's order: after a refusal this puts the chapter back where it was
		if (pending === 0 && !dragging) show(chapters);
		if (error !== null) toast({ message: error, category: 'error' });
	}

	/** A refusal of the storyline's own forms (Move, Delete), on whichever page shows it. */
	const refusal = $derived(refusalIn<WorkbenchScope>(page.form, 'storyline')?.error ?? null);
</script>

{#snippet body()}
	{#if chapters.length === 0}
		<EmptyState title="No chapters yet" hint="Import chapters or generate the first one">
			{#snippet action()}<Button variant="outline" size="sm" href="/stories/{storyId}/import">Import chapters</Button>{/snippet}
		</EmptyState>
	{:else}
		<ol
			class="chapter-list"
			aria-label="Chapters"
			use:dndzone={{ items, type: 'storyline', dragDisabled: items.length < 2, zoneTabIndex: -1, dropTargetStyle: {} }}
			onconsider={consider}
			onfinalize={finalize}
		>
			{#each items as chapter, i (chapter.id)}
				<ChapterRow {storyId} {chapter} current={chapter.id === currentId} first={i === 0} last={i === items.length - 1} />
			{/each}
		</ol>
	{/if}
	<ErrorSlot error={refusal} />
	<Button class="w-full" href="/stories/{storyId}/export.html" data-sveltekit-reload onclick={() => toast({ message: 'Export downloaded', category: 'success' })}>Export HTML</Button>
	<p class="storyline-links">
		<a href="/stories/{storyId}/export.html?preview=1" data-sveltekit-reload>preview export</a>
		<a href="/stories/{storyId}/trash">Trash</a>
	</p>
{/snippet}

{#if bare}
	<section class="bare" id="storyline">
		<h2 class="bare-title">Storyline</h2>
		{@render body()}
	</section>
{:else}
	<Card.Root size="sm" id="storyline">
		<Card.Header><Card.Title>Storyline</Card.Title></Card.Header>
		<Card.Content>{@render body()}</Card.Content>
	</Card.Root>
{/if}

<style>
	.bare-title {
		margin-bottom: 0.5rem;
		font-size: 0.875rem;
		font-weight: 600;
	}
	.chapter-list {
		counter-reset: chapter;
		list-style: none;
		margin: 0 0 0.75rem;
		padding: 0;
		font-family: var(--font-story);
	}
	.storyline-links {
		display: flex;
		justify-content: space-between;
		margin-top: 0.5rem;
		font-size: 0.75rem;
	}
	.storyline-links a {
		color: var(--muted-foreground);
	}
</style>
