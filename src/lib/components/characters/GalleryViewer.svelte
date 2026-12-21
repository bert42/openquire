<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import * as Dialog from '#lib/components/ui/dialog/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import { deleteGalleryPictureConfirm } from '#lib/client/confirm-texts';
	import { useAsPortrait } from '#lib/client/gallery';
	import { toast } from '#lib/client/toast';
	import type { GalleryItem } from '#lib/server/characters/gallery';

	/**
	 * A character's gallery picture shown large: steps through the gallery with the arrow buttons or keys, can make the
	 * picture the portrait, and can delete it (moving to the next, or closing after the last).
	 */
	let {
		character,
		items,
		index = $bindable(0),
		open = $bindable(false),
	}: {
		character: { id: number; name: string };
		items: GalleryItem[];
		index?: number;
		open?: boolean;
	} = $props();

	let error = $state<string | null>(null);
	let busy = $state(false);
	const current = $derived(items[index] ?? null);
	const total = $derived(items.length);

	/**
	 * Moves by one picture within the gallery.
	 * @param delta -1 for previous, 1 for next
	 */
	function step(delta: number): void {
		const next = index + delta;
		if (next < 0 || next >= total) return;
		index = next;
		error = null;
	}

	/** Left and Right arrow keys step through the gallery while the viewer is open. */
	function onKey(e: KeyboardEvent): void {
		if (!open || busy) return;
		if (e.key === 'ArrowLeft') {
			e.preventDefault();
			step(-1);
		} else if (e.key === 'ArrowRight') {
			e.preventDefault();
			step(1);
		}
	}

	/** Makes the shown picture the portrait, then re-reads the page so the badge and the picture card follow. */
	async function portrait(): Promise<'ok' | 'fail'> {
		if (!current) return 'fail';
		busy = true;
		error = null;
		try {
			await useAsPortrait(character.id, current.id);
			await invalidateAll();
			toast({ message: 'Portrait changed', category: 'success' });
			return 'ok';
		} catch (e) {
			error = e instanceof Error ? e.message : 'Could not change the portrait.';
			return 'fail';
		} finally {
			busy = false;
		}
	}

	/** Deletes the shown picture; the viewer steps to the next one, or closes after the last. */
	async function remove(): Promise<'ok' | 'fail'> {
		if (!current) return 'fail';
		busy = true;
		error = null;
		const last = index >= total - 1;
		try {
			const res = await fetch(`/characters/${character.id}/gallery/${current.id}/delete`, { method: 'POST' });
			if (!res.ok) {
				const type = res.headers.get('content-type') ?? '';
				const raw = type.includes('application/json') ? (((await res.json().catch(() => ({}))) as { message?: string }).message ?? '') : await res.text();
				error = raw.trim() || 'Could not delete the picture.';
				return 'fail';
			}
			await invalidateAll();
			if (last) open = false;
			return 'ok';
		} catch {
			error = 'Could not delete the picture.';
			return 'fail';
		} finally {
			busy = false;
		}
	}
</script>

<svelte:window onkeydown={onKey} />

<Dialog.Root bind:open>
	<Dialog.Content class="gallery-viewer w-auto max-w-[min(92vw,64rem)] p-3 sm:max-w-[min(92vw,64rem)]" data-gallery-viewer>
		<Dialog.Title class="sr-only">{character.name}, gallery picture</Dialog.Title>
		<Dialog.Description class="sr-only">Picture {index + 1} of {total}: the picture, larger.</Dialog.Description>
		{#if current}
			<div class="viewer-body">
				<img class="viewer-image" src={`/characters/${character.id}/gallery/${current.id}`} alt={`${character.name}, picture ${index + 1}`} />
			</div>
			<div class="viewer-bar">
				<span class="viewer-steps">
					<button type="button" class="viewer-nav" aria-label="Previous picture" disabled={index === 0 || busy} onclick={() => step(-1)}>←</button>
					<span class="viewer-count" data-gallery-count>{index + 1} of {total}</span>
					<button type="button" class="viewer-nav" aria-label="Next picture" disabled={index >= total - 1 || busy} onclick={() => step(1)}>→</button>
				</span>
				{#if current.isPortrait}
					<span class="viewer-portrait-note" data-is-portrait>This is the portrait</span>
				{:else}
					<ActionButton label="Use as portrait" busyLabel="Setting…" onclick={portrait} />
				{/if}
				<ActionButton
					variant="destructive"
					label="Delete"
					busyLabel="Deleting…"
					confirm={deleteGalleryPictureConfirm()}
					confirmLabel="Delete"
					onclick={remove}
				/>
			</div>
			{#if error}<p class="viewer-error" role="alert">{error}</p>{/if}
		{/if}
	</Dialog.Content>
</Dialog.Root>

<style>
	.viewer-body {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		justify-content: center;
	}
	.viewer-image {
		display: block;
		max-width: 100%;
		max-height: 78vh;
		width: auto;
		height: auto;
		margin: 0 auto;
		border-radius: calc(var(--radius) - 2px);
	}
	.viewer-nav {
		flex: none;
		padding: 0.4rem 0.6rem;
		border-radius: var(--radius);
		color: var(--muted-foreground);
		font-size: 1.1rem;
	}
	.viewer-nav:hover:not(:disabled) {
		background: var(--muted);
		color: var(--foreground);
	}
	.viewer-nav:disabled {
		opacity: 0.35;
	}
	.viewer-nav:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.viewer-bar {
		display: flex;
		flex-wrap: wrap;
		gap: 0.75rem;
		align-items: center;
		justify-content: center;
		margin-top: 0.75rem;
	}
	.viewer-steps {
		display: inline-flex;
		gap: 0.25rem;
		align-items: center;
	}
	.viewer-count {
		color: var(--muted-foreground);
		font-size: 0.85rem;
	}
	.viewer-portrait-note {
		font-size: 0.85rem;
		font-weight: 600;
	}
	.viewer-error {
		margin: 0.5rem 0 0;
		color: var(--save-failed);
		font-size: 0.85rem;
		text-align: center;
	}
</style>
