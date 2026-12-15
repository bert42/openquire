<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { enhance, type SubmitFunction } from '$app/forms';
	import * as Dialog from '#lib/components/ui/dialog/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import { createGenerationStream } from '#lib/client/stream.svelte';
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

	const stream = createGenerationStream();
	let followed = $state<number | null>(null);
	let refreshing = $state(false);
	let open = $state(false);
	let promptText = $state('');
	let keepError = $state<string | null>(null);
	let zoomed = $state(false);
	const draft = $derived(pictures.draft);
	const live = $derived(draft?.status === 'running' || stream.live || refreshing);
	/** Why a first picture cannot be generated yet, or null. */
	const blocked = $derived(!pictures.configured ? 'settings' : !pictures.hasLooks ? 'looks' : null);

	/** Reloads the maker once a followed run ends, so the candidate or its failure shows. */
	async function ended(): Promise<void> {
		refreshing = true;
		try {
			await invalidateAll();
		} finally {
			refreshing = false;
		}
	}

	// A running picture (just started, or found by a reload) is followed to its end.
	$effect(() => {
		const id = draft?.status === 'running' ? draft.generationId : null;
		if (id === null) {
			// nothing runs: forget the last run, since the database may give the next one the same id
			untrack(() => (followed = null));
			return;
		}
		if (followed === id) return;
		untrack(() => {
			followed = id;
			stream.attach(id, () => void ended());
		});
	});

	onDestroy(() => stream.detach());

	/**
	 * Opens the prompt window with the text a picture would start from.
	 * @param text the prompt to show: Looks and the style, or the last prompt for Try again
	 */
	async function openWindow(text: string): Promise<void> {
		promptText = text;
		open = true;
	}

	/** The window's form: a refusal keeps the window open and stays on this sheet; a start closes it. */
	const submitPrompt: SubmitFunction = () => async ({ result, update }) => {
		if (result.type === 'failure') {
			await update({ navigate: false, reset: false });
			return;
		}
		open = false;
		await update();
	};

	/** A refusal stays on this sheet: SvelteKit would otherwise navigate to the action's own path. */
	const stayOnFailure: SubmitFunction = () => async ({ result, update }) => {
		if (result.type === 'failure') await update({ navigate: false });
		else await update();
	};

	/**
	 * Keeps the candidate: fetches it, shrinks it as an upload is shrunk, stores it as the character's picture, then
	 * discards the candidate. Any failure leaves the candidate and the saved picture as they were.
	 */
	async function keep(): Promise<'ok' | 'fail'> {
		if (!draft) return 'fail';
		keepError = null;
		try {
			const got = await fetch(`/characters/${character.id}/picture/draft?v=${draft.stamp}`, { cache: 'no-store' });
			if (!got.ok) throw new Error('The candidate could not be read.');
			const body = new FormData();
			body.append('picture', await shrinkImage(await got.blob()), 'picture.webp');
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
