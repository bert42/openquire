<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { addToGallery } from '#lib/client/gallery';
	import * as Card from '#lib/components/ui/card/index';
	import type { GalleryItem } from '#lib/server/characters/gallery';
	import GalleryViewer from './GalleryViewer.svelte';

	/**
	 * A character's gallery: a grid of thumbs with the portrait marked, and an Add pictures control (also by dropping
	 * files on the card) that shrinks and posts the chosen files one after another.
	 */
	let { character, items }: { character: { id: number; name: string }; items: GalleryItem[] } = $props();

	let input = $state<HTMLInputElement | null>(null);
	let busy = $state(false);
	let progress = $state<{ current: number; total: number } | null>(null);
	let failures = $state<string[]>([]);
	let dragging = $state(false);
	let viewerOpen = $state(false);
	let viewerIndex = $state(0);

	const count = $derived(items.length);
	const heading = $derived(count === 0 ? 'Gallery' : `Gallery · ${count} ${count === 1 ? 'picture' : 'pictures'}`);
	const addLabel = $derived(progress ? `Adding ${progress.current} of ${progress.total}…` : 'Add pictures');

	/**
	 * Adds the chosen files one after another. A file that fails is named in the alert and the queue goes on; a 413 or
	 * 409 refusal stops it, since every later file would fail the same way. The page is re-read when the queue ends.
	 * @param fileList the chosen files
	 */
	async function addFiles(fileList: FileList | File[] | null): Promise<void> {
		const files = Array.from(fileList ?? []);
		if (files.length === 0 || busy) return;
		busy = true;
		failures = [];
		try {
			for (let i = 0; i < files.length; i++) {
				const file = files[i]!;
				progress = { current: i + 1, total: files.length };
				try {
					await addToGallery(character.id, file);
				} catch (e) {
					const message = e instanceof Error ? e.message : 'Could not add the picture.';
					failures = [...failures, `${file.name}: ${message}`];
					const status = (e as { status?: number }).status;
					if (status === 413 || status === 409) break;
				}
			}
		} finally {
			busy = false;
			progress = null;
			if (input) input.value = '';
			await invalidateAll();
		}
	}

	/** Opens the viewer on the clicked picture. */
	function openAt(index: number): void {
		viewerIndex = index;
		viewerOpen = true;
	}

	/** Files dropped on the card are added like chosen files. */
	function onDrop(e: DragEvent): void {
		e.preventDefault();
		dragging = false;
		if (!busy) void addFiles(e.dataTransfer?.files ?? null);
	}
</script>

<Card.Root size="sm" data-block="gallery">
	<Card.Content>
		<section
			class="gallery"
			class:dragging
			aria-label="Gallery"
			ondragover={(e) => {
				e.preventDefault();
				if (!busy) dragging = true;
			}}
			ondragleave={() => (dragging = false)}
			ondrop={onDrop}
		>
			<div class="gallery-head">
				<h2 class="text-sm font-medium">{heading}</h2>
				<button type="button" class="gallery-add-text" disabled={busy} onclick={() => input?.click()}>{addLabel}</button>
				<input
					bind:this={input}
					type="file"
					multiple
					accept="image/png,image/jpeg,image/webp"
					class="sr-only"
					tabindex="-1"
					disabled={busy}
					aria-label="Add images to the gallery"
					onchange={() => void addFiles(input?.files ?? null)}
				/>
			</div>
			{#if count === 0}
				<p class="muted text-sm">No pictures yet. Add some to pick her portrait from.</p>
			{:else}
				<div class="gallery-grid">
					{#each items as item, i (item.id)}
						<button
							type="button"
							class="gallery-thumb"
							data-gallery-item
							data-portrait={item.isPortrait ? 'true' : undefined}
							aria-label={`Picture ${i + 1} of ${count}`}
							onclick={() => openAt(i)}
						>
							<img loading="lazy" src={`/characters/${character.id}/gallery/${item.id}/thumb`} alt="" />
							{#if item.isPortrait}<span class="gallery-badge">Portrait</span>{/if}
						</button>
					{/each}
				</div>
			{/if}
			{#if failures.length > 0}
				<ul class="gallery-errors" role="alert">
					{#each failures as failure, i (i)}
						<li>{failure}</li>
					{/each}
				</ul>
			{/if}
		</section>
	</Card.Content>
</Card.Root>

<GalleryViewer character={character} {items} bind:index={viewerIndex} bind:open={viewerOpen} />

<style>
	.gallery {
		display: grid;
		gap: 0.75rem;
	}
	.gallery.dragging {
		outline: 2px dashed var(--ring);
		outline-offset: 4px;
		border-radius: var(--radius);
	}
	.gallery-head {
		display: flex;
		flex-wrap: wrap;
		gap: 0.75rem;
		align-items: center;
		justify-content: space-between;
	}
	.gallery-add-text {
		border: 0;
		padding: 0;
		background: none;
		color: var(--brand);
		font: inherit;
		font-size: 0.85rem;
		text-decoration: underline;
		cursor: pointer;
	}
	.gallery-add-text:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
		border-radius: var(--radius);
	}
	.gallery-add-text:disabled {
		color: var(--muted-foreground);
		cursor: default;
		text-decoration: none;
	}
	.gallery-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(7rem, 1fr));
		gap: 0.5rem;
	}
	.gallery-thumb {
		position: relative;
		display: block;
		aspect-ratio: 1;
		overflow: hidden;
		border-radius: var(--radius);
		background: var(--muted);
	}
	.gallery-thumb:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.gallery-thumb img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.gallery-badge {
		position: absolute;
		left: 0.3rem;
		bottom: 0.3rem;
		padding: 0.05rem 0.35rem;
		border-radius: var(--radius);
		background: var(--background);
		color: var(--foreground);
		font-size: 0.7rem;
		font-weight: 600;
	}
	.gallery-errors {
		margin: 0;
		color: var(--save-failed);
		font-size: 0.85rem;
	}
</style>
