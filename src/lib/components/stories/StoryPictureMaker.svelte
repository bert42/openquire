<script lang="ts">
	import { untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { enhance } from '$app/forms';
	import { submitting } from '#lib/client/results.svelte';
	import * as Card from '#lib/components/ui/card/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import { createFollower } from '#lib/client/follower.svelte';
	import { shrinkImage } from '#lib/client/shrink-image';
	import { toast } from '#lib/client/toast';
	import PictureZoom from '#lib/components/characters/PictureZoom.svelte';
	import StoryCard from './StoryCard.svelte';
	import type { StoryCardRow, StoryPictureState } from '#lib/server/data';

	/** The longest side of a kept story picture, in pixels. */
	const KEPT_SIDE = 1600;

	/**
	 * The Story picture card of a story's settings: the kept picture (with Remove and a card preview whose Position
	 * slider saves as it moves), and the maker: Make a picture starts the co-author's scene and then the painting,
	 * followed to its end here (or found again after leaving the page); the candidate shows with the scene it was painted
	 * from, a preview of the Stories card and a Position slider, and offers Keep, Make another and Discard. The kept
	 * picture changes only on Keep, which shrinks the candidate in the browser and uploads it like any chosen picture.
	 */
	let {
		story,
		card,
		pictures,
		refusal = null,
	}: {
		story: { id: number; title: string };
		card: StoryCardRow | null;
		pictures: StoryPictureState;
		refusal?: { error: string; link?: { href: string; label: string } } | null;
	} = $props();

	let keepError = $state<string | null>(null);
	let keptError = $state<string | null>(null);
	let zoomed = $state(false);
	/** Where the candidate's band sits, 0 top to 100 bottom; a new candidate starts in the middle. */
	let candidatePosition = $state(50);
	/** Where the kept picture's band sits; follows the saved position. */
	let keptPosition = $state(untrack(() => pictures.picture?.position ?? 50));
	const draft = $derived(pictures.draft);
	const picture = $derived(pictures.picture);

	$effect(() => {
		void draft?.stamp;
		untrack(() => (candidatePosition = 50));
	});
	/** The kept position being posted, and the newest value waiting behind it (the last one always wins). */
	let positionSaving = false;
	let positionQueued: number | null = null;
	$effect(() => {
		const saved = picture?.position ?? 50;
		// A load that lands while a save is going or waiting is older than the slider: it must not move it back.
		untrack(() => {
			if (!positionSaving && positionQueued === null) keptPosition = saved;
		});
	});

	/** A running run (just started, or found by a reload) is followed to its end; then the maker is re-read, so the next step, the candidate or its failure shows. */
	const run = createFollower({
		stored: () => (draft?.generationId == null ? null : { id: draft.generationId, live: draft.status === 'writing' || draft.status === 'painting' }),
		refresh: () => invalidateAll(),
	});
	const live = $derived(run.live);
	/** Which line shows while a run goes: the scene is being written until the picture's run is the newest. */
	const step = $derived<'writing' | 'painting'>(draft?.status === 'painting' ? 'painting' : 'writing');
	const status = $derived(live ? step : (draft?.status ?? 'none'));
	const blocked = $derived(!pictures.configured || pictures.trial || !pictures.hasSource);
	const candidateSrc = $derived(draft ? `/stories/${story.id}/picture/draft?v=${draft.stamp}` : '');

	/** A refusal stays on this page: SvelteKit would otherwise navigate to the action's own path. */
	const stayOnFailure = submitting({ reset: true, stay: true });

	/**
	 * Reads what a refused request said.
	 * @param res the refused response
	 * @param fallback what to say when it said nothing
	 */
	async function reasonOf(res: Response, fallback: string): Promise<string> {
		const text = res.headers.get('content-type')?.includes('application/json') ? ((await res.json()).message ?? '') : await res.text();
		return text.trim() || fallback;
	}

	/**
	 * Keeps the candidate: fetches it, shrinks it (longest side 1600 px, WebP), stores it as the story's picture with the
	 * chosen position, then discards the candidate. Any failure leaves the candidate and the kept picture as they were.
	 */
	async function keep(): Promise<'ok' | 'fail'> {
		if (!draft) return 'fail';
		keepError = null;
		try {
			const got = await fetch(candidateSrc, { cache: 'no-store' });
			if (!got.ok) throw new Error('The candidate could not be read.');
			const body = new FormData();
			body.append('picture', await shrinkImage(await got.blob(), KEPT_SIDE), 'picture.webp');
			body.append('position', String(candidatePosition));
			const res = await fetch(`/stories/${story.id}/picture`, { method: 'POST', body });
			if (!res.ok) throw new Error(await reasonOf(res, 'Could not save the picture.'));
			const gone = new FormData();
			gone.append('draftId', String(draft.id));
			const dropped = await fetch(`/stories/${story.id}/settings?/discardPicture`, { method: 'POST', body: gone, headers: { 'x-sveltekit-action': 'true', accept: 'application/json' } }).catch(() => null);
			const outcome = dropped?.ok ? ((await dropped.json().catch(() => null)) as { type?: string } | null)?.type : undefined;
			await invalidateAll();
			if (outcome !== 'success' && outcome !== 'redirect') {
				keepError = 'The picture is saved, but the candidate could not be removed. Press Discard to remove it.';
				return 'fail';
			}
			toast({ message: 'Picture saved', category: 'success' });
			return 'ok';
		} catch (e) {
			keepError = e instanceof Error ? e.message : 'Could not save the picture.';
			return 'fail';
		}
	}

	/** Removes the kept picture (the button has asked first). */
	async function remove(): Promise<'ok' | 'fail'> {
		keptError = null;
		try {
			const res = await fetch(`/stories/${story.id}/picture`, { method: 'DELETE' });
			if (!res.ok) throw new Error(await reasonOf(res, 'Could not remove the picture.'));
			await invalidateAll();
			toast({ message: 'Picture removed', category: 'success' });
			return 'ok';
		} catch (e) {
			keptError = e instanceof Error ? e.message : 'Could not remove the picture.';
			return 'fail';
		}
	}

	/**
	 * Saves the kept picture's position once the slider is let go (a key press or a click on it counts). One post goes at a
	 * time and a change made meanwhile waits behind it (only the newest waits), so the last value always wins; nothing is
	 * reloaded afterwards, the slider already shows what was saved.
	 */
	async function savePosition(): Promise<void> {
		positionQueued = keptPosition;
		if (positionSaving) return;
		positionSaving = true;
		keptError = null;
		try {
			while (positionQueued !== null) {
				const position = positionQueued;
				positionQueued = null;
				const res = await fetch(`/stories/${story.id}/picture/position`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ position }),
				});
				if (!res.ok) throw new Error(await reasonOf(res, 'Could not save the position.'));
			}
		} catch (e) {
			positionQueued = null;
			keptError = e instanceof Error ? e.message : 'Could not save the position.';
		} finally {
			positionSaving = false;
		}
	}
</script>

{#snippet slider(label: string, position: number, oninput: (value: number) => void, onchange?: () => void)}
	<div class="position">
		<span class="position-label" aria-hidden="true">Position</span>
		<span class="position-end muted text-sm" aria-hidden="true">top</span>
		<input
			type="range"
			name="position"
			aria-label={label}
			min="0"
			max="100"
			step="1"
			value={position}
			oninput={(e) => oninput(Number(e.currentTarget.value))}
			onchange={() => onchange?.()}
		/>
		<span class="position-end muted text-sm" aria-hidden="true">bottom</span>
	</div>
{/snippet}

<Card.Root size="sm" data-block="story-picture" data-story-picture-status={status}>
	<Card.Header>
		<Card.Title>Story picture</Card.Title>
	</Card.Header>
	<Card.Content class="grid gap-4">
		{#if picture}
			<div class="kept grid gap-2" data-kept-picture>
				<img class="kept-image" src="/stories/{story.id}/picture?v={picture.version}" alt="The kept scene, shown behind the story's card on the Stories page" />
				{#if card}<StoryCard {card} preview={{ src: `/stories/${story.id}/picture?v=${picture.version}`, position: keptPosition }} />{/if}
				{@render slider('Position of the kept picture', keptPosition, (v) => (keptPosition = v), savePosition)}
				<div class="maker-row">
					<ActionButton variant="outline" size="sm" label="Remove" busyLabel="Removing…" confirm="Remove the story picture? The Stories page card goes back to plain." confirmLabel="Remove" onclick={remove} />
				</div>
				{#if keptError}<p class="picture-error" role="alert" data-kept-error>{keptError}</p>{/if}
			</div>
		{:else}
			<p class="muted text-sm" data-no-picture>No picture yet</p>
		{/if}

		<div class="maker grid gap-3">
			{#if live}
				<div class="maker-row" role="status">
					<span class="muted text-sm">{step === 'writing' ? 'The co-author is picturing the story…' : 'A picture is being made…'}</span>
					<form method="POST" action="?/stopPicture" use:enhance={stayOnFailure}>
						<input type="hidden" name="draftId" value={draft?.id} />
						<ActionButton variant="outline" size="sm" label="Stop" busyLabel="Stopping…" />
					</form>
				</div>
			{:else if draft?.status === 'ready'}
				<div class="candidate" data-candidate>
					<button type="button" class="candidate-open" aria-label="Show the candidate larger" onclick={() => (zoomed = true)}>
						<img class="candidate-image" src={candidateSrc} alt="A candidate scene for the story" />
					</button>
					<PictureZoom bind:open={zoomed} src={candidateSrc} alt="A candidate scene for the story" />
					<div class="grid gap-1">
						<h3 class="scene-title">What the co-author pictured</h3>
						<p class="scene" data-scene>{draft.scene}</p>
					</div>
					{#if card}<StoryCard {card} preview={{ src: candidateSrc, position: candidatePosition }} />{/if}
					{@render slider('Position of the candidate', candidatePosition, (v) => (candidatePosition = v))}
				</div>
				<div class="maker-row">
					<ActionButton label="Keep" busyLabel="Keeping…" onclick={keep} />
					<form method="POST" action="?/makePicture" use:enhance={stayOnFailure}>
						<ActionButton model variant="outline" label="Make another" busyLabel="Starting…" disabled={blocked} />
					</form>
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
					<p class="picture-error" role="alert" data-picture-lost>{run.error}</p>
				{/if}
				<div class="maker-row">
					<form method="POST" action="?/makePicture" use:enhance={stayOnFailure}>
						<ActionButton model label="Try again" busyLabel="Starting…" disabled={blocked} />
					</form>
					<form method="POST" action="?/discardPicture" use:enhance={stayOnFailure}>
						<input type="hidden" name="draftId" value={draft.id} />
						<ActionButton variant="ghost" label="Discard" busyLabel="Discarding…" />
					</form>
				</div>
			{:else}
				<div class="maker-row">
					<form method="POST" action="?/makePicture" use:enhance={stayOnFailure}>
						<ActionButton model variant="outline" label={picture ? 'Make another' : 'Make a picture'} busyLabel="Starting…" disabled={blocked} />
					</form>
				</div>
			{/if}

			{#if pictures.trialRefusal}
				<p class="muted text-sm" data-picture-hint="trial">{pictures.trialRefusal.text} (<a href={pictures.trialRefusal.link.href}>{pictures.trialRefusal.link.label}</a>)</p>
			{:else if !pictures.configured}
				<p class="muted text-sm" data-picture-hint="settings">Set one up in <a href="/settings/pictures">Settings → Pictures</a></p>
			{/if}
			{#if pictures.nothingToRead}<p class="muted text-sm" data-picture-hint="source">{pictures.nothingToRead}</p>{/if}
			{#if refusal && draft?.status !== 'failed'}<ErrorSlot error={refusal.error} link={refusal.link ?? null} />{/if}
		</div>
	</Card.Content>
</Card.Root>

<style>
	.maker-row {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem;
		align-items: center;
	}
	.kept-image {
		display: block;
		width: 100%;
		max-height: 14rem;
		object-fit: cover;
		border-radius: var(--radius);
		background: var(--muted);
	}
	.candidate {
		display: grid;
		gap: 0.8rem;
	}
	.candidate-open {
		display: block;
		padding: 0;
		cursor: zoom-in;
		width: 100%;
		overflow: hidden;
		border-radius: var(--radius);
		background: var(--muted);
	}
	.candidate-open:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.candidate-image {
		display: block;
		width: 100%;
		max-height: 18rem;
		object-fit: cover;
	}
	.scene-title {
		margin: 0;
		font-size: 0.85rem;
		font-weight: 600;
	}
	.scene {
		margin: 0;
		font-size: 0.9rem;
		line-height: 1.5;
	}
	.position {
		display: grid;
		grid-template-columns: auto auto 1fr auto;
		align-items: center;
		gap: 0.6rem;
	}
	.position-label {
		font-size: 0.85rem;
		font-weight: 500;
	}
	.position input[type='range'] {
		width: 100%;
		accent-color: var(--brand);
	}
	.position input[type='range']:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.picture-error {
		margin: 0;
		color: var(--save-failed);
		font-size: 0.85rem;
	}
	.maker a {
		color: var(--brand);
		text-decoration: underline;
	}
</style>
