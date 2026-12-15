<script lang="ts">
	import { goto } from '$app/navigation';
	import { applyAction, enhance } from '$app/forms';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import { shrinkImage } from '#lib/client/shrink-image';

	/** Imports a SillyTavern card (PNG with embedded JSON, or JSON); a PNG's picture is shrunk before upload. */
	let { action = '?/import', storyId = null }: { action?: string; storyId?: number | null } = $props();

	let error = $state<string | null>(null);
	let picture = $state<Blob | null>(null);
	let preparing = $state(false);

	/** Prepares the shrunk picture of a chosen PNG; the Import button waits until it is ready. */
	async function chosen(e: Event): Promise<void> {
		const file = (e.currentTarget as HTMLInputElement).files?.[0];
		picture = null;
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
	<label class="grid gap-1.5 text-sm font-medium">
		Card (.png or .json)
		<input
			type="file"
			name="card"
			accept="image/png,.png,application/json,.json"
			class="card-file text-muted-foreground block w-full text-sm font-normal file:mr-3 file:cursor-pointer file:rounded-md file:border file:border-solid file:border-border file:bg-card file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-foreground"
			onchange={chosen}
		/>
	</label>
	<div><ActionButton label="Import card" busyLabel={preparing ? 'Preparing…' : 'Importing…'} variant="outline" disabled={preparing} /></div>
	{#if error}<p class="card-error" role="alert">{error}</p>{/if}
</form>

<style>
	.card-error {
		color: var(--save-failed);
		font-size: 0.85rem;
	}
</style>
