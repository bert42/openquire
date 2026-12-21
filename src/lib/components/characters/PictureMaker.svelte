<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { enhance } from '$app/forms';
	import { submitting } from '#lib/client/results.svelte';
	import * as Dialog from '#lib/components/ui/dialog/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import { createFollower } from '#lib/client/follower.svelte';
	import { addToGallery } from '#lib/client/gallery';
	import { shrinkImage } from '#lib/client/shrink-image';
	import { toast } from '#lib/client/toast';
	import PictureZoom from './PictureZoom.svelte';
	import type { PicturesState } from '#lib/server/data';

	/**
	 * Generates a character's portrait: shows the prompt (her Looks, then the style) in a window where it can be edited
	 * for this one picture, follows the run, and offers Keep, Try again and Discard on the candidate. The saved picture
	 * is changed only by Keep, which shrinks the candidate in the browser and uploads it like any chosen picture.
	 */
	let {
		character,
		pictures,
		error = null,
	}: {
		character: { id: number; name: string; pictureVersion: number };
		pictures: PicturesState;
		error?: string | null;
	} = $props();

	let open = $state(false);
	let promptText = $state('');
	let keepError = $state<string | null>(null);
	let zoomed = $state(false);
	const draft = $derived(pictures.draft);
	/** A running picture (just started, or found by a reload) is followed to its end; then the maker is re-read, so the candidate or its failure shows. */
	const run = createFollower({
		stored: () => (draft?.generationId == null ? null : { id: draft.generationId, live: draft.status === 'running' }),
		refresh: () => invalidateAll(),
	});
	const live = $derived(run.live);
	/** Why a first picture cannot be generated yet, or null. */
	const blocked = $derived(!pictures.configured ? 'settings' : !pictures.hasLooks ? 'looks' : null);

	/**
	 * Opens the prompt window with the text a picture would start from.
	 * @param text the prompt to show: Looks and the style, or the last prompt for Try again
	 */
	async function openWindow(text: string): Promise<void> {
		promptText = text;
		open = true;
	}

	/** The window's form: a refusal keeps the window open and stays on this sheet; a start closes it. */
	const submitPrompt = submitting({
		reset: true,
		stay: true,
		onResult: (result) => {
			if (result.type !== 'failure') open = false;
		},
	});

	/** A refusal stays on this sheet: SvelteKit would otherwise navigate to the action's own path. */
	const stayOnFailure = submitting({ reset: true, stay: true });

	/**
	 * Keeps the candidate: fetches it, adds it to the gallery and stores it as the character's picture (marked as that
	 * gallery picture), then discards the candidate. When the gallery refuses it, the portrait is still saved without a
	 * gallery picture and the refusal is shown beside it. Any failure leaves the candidate and the saved picture as they
	 * were.
	 */
	async function keep(): Promise<'ok' | 'fail'> {
		if (!draft) return 'fail';
		keepError = null;
		try {
			const got = await fetch(`/characters/${character.id}/picture/draft?v=${draft.stamp}`, { cache: 'no-store' });
			if (!got.ok) throw new Error('The candidate could not be read.');
			const blob = await got.blob();
			let galleryId: number | undefined;
			try {
				galleryId = await addToGallery(character.id, blob);
			} catch (e) {
				keepError = e instanceof Error ? e.message : 'Could not add the picture to the gallery.';
			}
			const body = new FormData();
			body.append('picture', await shrinkImage(blob), 'picture.webp');
			if (galleryId !== undefined) body.append('gallery_id', String(galleryId));
			const res = await fetch(`/characters/${character.id}/picture`, { method: 'POST', body });
			if (!res.ok) {
				const text = res.headers.get('content-type')?.includes('application/json') ? ((await res.json()).message ?? '') : await res.text();
				throw new Error(text.trim() || 'Could not save the picture.');
			}
			const gone = new FormData();
			gone.append('draftId', String(draft.id));
			await fetch(`/characters/${character.id}?/discardPicture`, { method: 'POST', body: gone, headers: { 'x-sveltekit-action': 'true', accept: 'application/json' } });
			await invalidateAll();
			toast({ message: 'Picture saved', category: 'success' });
			return 'ok';
		} catch (e) {
			keepError = e instanceof Error ? e.message : 'Could not save the picture.';
			return 'fail';
		}
	}
</script>

<section class="picture-maker" data-block="picture-maker" data-picture-status={live ? 'running' : (draft?.status ?? 'closed')}>
	{#if live}
		<div class="maker-row" role="status">
			<span class="muted text-sm">A picture is being made…</span>
			<form method="POST" action="?/stopPicture" use:enhance={stayOnFailure}>
				<input type="hidden" name="draftId" value={draft?.id} />
				<ActionButton variant="outline" size="sm" label="Stop" busyLabel="Stopping…" />
			</form>
		</div>
	{:else if draft?.status === 'ready'}
		<button type="button" class="candidate" data-candidate aria-label="Show the candidate larger" onclick={() => (zoomed = true)}>
			<img src={`/characters/${character.id}/picture/draft?v=${draft.stamp}`} alt={`${character.name}, a candidate portrait`} />
		</button>
		<PictureZoom bind:open={zoomed} src={`/characters/${character.id}/picture/draft?v=${draft.stamp}`} alt={`${character.name}, a candidate portrait`} />
		<div class="maker-row">
			<ActionButton label="Keep" busyLabel="Keeping…" onclick={keep} />
			<ActionButton model variant="outline" label="Try again" busyLabel="Opening…" disabled={!pictures.configured} onclick={() => openWindow(draft.prompt)} />
			<form method="POST" action="?/discardPicture" use:enhance={stayOnFailure}>
				<input type="hidden" name="draftId" value={draft.id} />
				<ActionButton variant="ghost" label="Discard" busyLabel="Discarding…" />
			</form>
		</div>
		{#if keepError}<p class="picture-error" role="alert" data-keep-error>{keepError}</p>{/if}
	{:else if draft}
		{#if draft.status === 'failed'}
			<p class="picture-error" role="alert">{draft.error ?? 'The picture failed.'}</p>
		{:else if draft.status === 'stopped'}
			<p class="muted text-sm">Stopped.</p>
		{:else if run.error}
			<p class="picture-error error" role="alert" data-picture-lost>{run.error}</p>
		{/if}
		<div class="maker-row">
			<ActionButton model label="Try again" busyLabel="Opening…" disabled={!pictures.configured} onclick={() => openWindow(draft.prompt)} />
			<form method="POST" action="?/discardPicture" use:enhance={stayOnFailure}>
				<input type="hidden" name="draftId" value={draft.id} />
				<ActionButton variant="ghost" label="Discard" busyLabel="Discarding…" />
			</form>
		</div>
	{:else}
		<div class="maker-row">
			<ActionButton model variant="outline" label="Generate picture" busyLabel="Opening…" disabled={blocked !== null} onclick={() => openWindow(pictures.prompt)} />
		</div>
	{/if}
	{#if keepError && draft?.status !== 'ready'}<p class="picture-error" role="alert" data-keep-error>{keepError}</p>{/if}
	{#if !pictures.configured}
		<p class="muted text-sm" data-picture-hint="settings">Set one up in <a href="/settings/pictures">Settings → Pictures</a></p>
	{:else if !draft && !pictures.hasLooks}
		<p class="muted text-sm" data-picture-hint="looks">Fill in Looks first, or expand the character</p>
	{/if}
	{#if error && !open && draft?.status !== 'failed'}<p class="picture-error" role="alert">{error}</p>{/if}
</section>

<Dialog.Root bind:open>
	<Dialog.Content id="picture-prompt-dialog" class="sm:max-w-xl">
		<Dialog.Header>
			<Dialog.Title>Prompt for this picture</Dialog.Title>
			<Dialog.Description>Her Looks, then the style. What you change here is for this one picture only.</Dialog.Description>
		</Dialog.Header>
		<form method="POST" action="?/generatePicture" use:enhance={submitPrompt} class="grid gap-3">
			<textarea name="prompt" class="prompt-box" rows="10" maxlength="4000" aria-label="Prompt for this picture" bind:value={promptText}></textarea>
			{#if error}<p class="picture-error" role="alert">{error}</p>{/if}
			<Dialog.Footer>
				<ActionButton model label="Generate" busyLabel="Starting…" disabled={promptText.trim() === ''} />
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

<style>
	.picture-maker {
		display: grid;
		gap: 0.6rem;
		align-content: start;
	}
	.maker-row {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem;
		align-items: center;
	}
	.candidate {
		display: block;
		padding: 0;
		cursor: zoom-in;
		width: min(100%, 18rem);
		overflow: hidden;
		border-radius: var(--radius);
		background: var(--muted);
	}
	.candidate:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.candidate img {
		display: block;
		width: 100%;
		height: auto;
	}
	.picture-error {
		margin: 0;
		color: var(--save-failed);
		font-size: 0.85rem;
	}
	.picture-maker a {
		color: var(--brand);
		text-decoration: underline;
	}
	.prompt-box {
		width: 100%;
		padding: 0.6rem 0.7rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--background);
		font-size: 0.9rem;
		line-height: 1.5;
		resize: vertical;
	}
	.prompt-box:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 1px;
	}
</style>
