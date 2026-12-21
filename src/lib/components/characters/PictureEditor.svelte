<script lang="ts">
	import { untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { addToGallery } from '#lib/client/gallery';
	import { shrinkImage } from '#lib/client/shrink-image';
	import { toast } from '#lib/client/toast';
	import Portrait from './Portrait.svelte';
	import PictureZoom from './PictureZoom.svelte';

	/**
	 * Change or remove a saved character's picture; the version is the URL key, and removal returns the initial. A click
	 * on the picture shows it large. A chosen picture also joins the gallery; when the gallery refuses it (its limit, a
	 * full account), the portrait is still saved without a gallery picture and the refusal is shown beside it.
	 */
	let { character, warning = $bindable(null) }: { character: { id: number; name: string; pictureVersion: number }; warning?: string | null } = $props();

	let version = $state(untrack(() => character.pictureVersion));
	let busy = $state(false);
	let error = $state<string | null>(null);
	let input = $state<HTMLInputElement | null>(null);
	let zoomed = $state(false);

	/** Shrinks and uploads the chosen picture, adding it to the gallery first, then shows the new version. */
	async function upload(): Promise<void> {
		const file = input?.files?.[0];
		if (!file) return;
		busy = true;
		error = null;
		warning = null;
		try {
			let galleryId: number | undefined;
			try {
				galleryId = await addToGallery(character.id, file);
			} catch (e) {
				warning = e instanceof Error ? e.message : 'Could not add the picture to the gallery.';
			}
			const body = new FormData();
			body.append('picture', await shrinkImage(file), 'picture.webp');
			if (galleryId !== undefined) body.append('gallery_id', String(galleryId));
			const res = await fetch(`/characters/${character.id}/picture`, { method: 'POST', body });
			if (!res.ok) {
				const text = res.headers.get('content-type')?.includes('application/json') ? ((await res.json()).message ?? '') : await res.text();
				error = text.trim() || 'Could not upload the picture.';
				return;
			}
			version = (await res.json()).version;
			toast({ message: 'Picture saved', category: 'success' });
			await invalidateAll();
		} catch {
			warning = null;
			error = 'Could not read that picture.';
		} finally {
			busy = false;
			if (input) input.value = '';
		}
	}

	/** Removes the picture. */
	async function remove(): Promise<void> {
		busy = true;
		error = null;
		warning = null;
		try {
			const res = await fetch(`/characters/${character.id}/picture/delete`, { method: 'POST' });
			if (!res.ok) {
				error = 'Could not remove the picture.';
				return;
			}
			version = (await res.json()).version;
			toast({ message: 'Picture removed', category: 'success' });
			await invalidateAll();
		} catch {
			error = 'Could not remove the picture.';
		} finally {
			busy = false;
		}
	}
</script>

<div class="picture-editor" data-block="picture">
	{#if version > 0}
		<button type="button" class="picture-zoom-open" aria-label={`Show ${character.name}'s picture larger`} onclick={() => (zoomed = true)}>
			<Portrait id={character.id} name={character.name} {version} size="lg" />
		</button>
		<PictureZoom bind:open={zoomed} src={`/characters/${character.id}/picture?v=${version}`} alt={character.name} />
	{:else}
		<Portrait id={character.id} name={character.name} {version} size="lg" />
	{/if}
	<div class="grid gap-2">
		<label class="picture-label text-sm font-medium">
			Picture
			<input bind:this={input} type="file" accept="image/png,image/jpeg,image/webp" class="sr-only" onchange={upload} />
			<span class="picture-choose">{busy ? 'Working…' : 'Change picture'}</span>
		</label>
		{#if warning}<p class="picture-error" role="alert" data-gallery-warning>{warning}</p>{/if}
		{#if error}<p class="picture-error" role="alert">{error}</p>{/if}
		{#if version > 0}<button type="button" class="picture-remove" onclick={remove} disabled={busy}>Remove picture</button>{/if}
	</div>
</div>

<style>
	.picture-editor {
		display: flex;
		gap: 1rem;
		align-items: center;
	}
	.picture-zoom-open {
		border-radius: 50%;
		cursor: zoom-in;
	}
	.picture-zoom-open:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.picture-label {
		border-radius: var(--radius);
	}
	.picture-label:has(input:focus-visible) {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.picture-choose {
		margin-left: 0.5rem;
		color: var(--brand);
		text-decoration: underline;
		cursor: pointer;
	}
	.picture-remove {
		color: var(--save-failed);
		font-size: 0.8rem;
		text-align: left;
		text-decoration: underline;
	}
	.picture-error {
		color: var(--save-failed);
		font-size: 0.8rem;
	}
</style>
