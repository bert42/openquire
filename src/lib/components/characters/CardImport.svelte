<script lang="ts">
	import { goto } from '$app/navigation';
	import { applyAction, enhance } from '$app/forms';
	import UploadIcon from '@lucide/svelte/icons/upload';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import { shrinkImage } from '#lib/client/shrink-image';

	/** Imports a SillyTavern card (PNG with embedded JSON, or JSON); a PNG's picture is shrunk before upload. */
	let { action = '?/import', storyId = null }: { action?: string; storyId?: number | null } = $props();

	let error = $state<string | null>(null);
	let picture = $state<Blob | null>(null);
	let preparing = $state(false);
	/** The chosen file's name, shown beside the button. */
	let chosenName = $state<string | null>(null);

	/** Prepares the shrunk picture of a chosen PNG; the Import button waits until it is ready. */
	async function chosen(e: Event): Promise<void> {
		const file = (e.currentTarget as HTMLInputElement).files?.[0];
		picture = null;
		chosenName = file?.name ?? null;
		if (!file || !(file.type === 'image/png' || file.name.toLowerCase().endsWith('.png'))) return;
		preparing = true;
		try {
			picture = await shrinkImage(file);
		} catch {
			error = 'Could not read that picture.';
		} finally {
			preparing = false;
		}
	}

	/** Submits the card with the prepared picture, then opens the new sheet; a refusal shows here (and ends the button's busy state). */
	const submit = ({ formData }: { formData: FormData }) => {
		error = null;
		if (picture) formData.set('picture', picture, 'picture.webp');
		return async ({ result }: { result: any }) => {
			if (result.type === 'success' && result.data?.id) {
				// from the library the sheet confirms her and offers a story; from a story's import page she is in that story already
				const query = [storyId === null ? 'added=1' : null, result.data.droppedSystemPrompt ? 'dropped=1' : null].filter(Boolean).join('&');
				await goto(`/characters/${result.data.id}${query ? `?${query}` : ''}`);
				return;
			}
			error = (result.type === 'failure' && result.data?.error) || 'Could not import the card.';
			// the button stays busy until page.form changes: apply the refusal so it flashes red and frees itself
			if (result.type === 'failure') await applyAction(result);
		};
	};
</script>

<form method="POST" {action} enctype="multipart/form-data" use:enhance={submit} class="card-import grid gap-2" data-block="card-import">
	{#if storyId !== null}<input type="hidden" name="storyId" value={storyId} />{/if}
	<!-- the browser's own file control is hidden (still focusable); the label shows a button and the chosen name -->
	<label class="card-pick grid gap-1.5 text-sm font-medium">
		Card (.png or .json)
		<input type="file" name="card" accept="image/png,.png,application/json,.json" class="sr-only" onchange={chosen} />
		<span class="card-pick-row">
			<span class="card-choose"><UploadIcon aria-hidden="true" /> {chosenName ? 'Choose another' : 'Choose a file'}</span>
			<span class="card-name" class:empty={!chosenName} data-chosen>{chosenName ?? 'No file chosen'}</span>
		</span>
	</label>
	<div><ActionButton label="Import card" busyLabel={preparing ? 'Preparing…' : 'Importing…'} variant="outline" disabled={preparing} /></div>
	{#if error}<p class="card-error" role="alert">{error}</p>{/if}
</form>

<style>
	.card-pick {
		cursor: pointer;
	}
	.card-pick-row {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.35rem 0.6rem;
		min-width: 0;
		font-weight: 400;
	}
	.card-choose {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 0.4rem;
		padding: 0.4rem 0.75rem;
		border: 1px dashed color-mix(in srgb, var(--muted-foreground) 55%, transparent);
		border-radius: var(--radius);
		background: var(--card);
		font-weight: 500;
		transition:
			border-color 0.15s ease,
			background-color 0.15s ease;
	}
	.card-choose :global(svg) {
		width: 0.95rem;
		height: 0.95rem;
		color: var(--muted-foreground);
	}
	.card-pick:hover .card-choose {
		border-color: var(--brand);
		background: var(--muted);
	}
	.card-pick:has(input:focus-visible) .card-choose {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.card-name {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.card-name.empty {
		color: var(--muted-foreground);
	}
	.card-error {
		color: var(--save-failed);
		font-size: 0.85rem;
	}
</style>
