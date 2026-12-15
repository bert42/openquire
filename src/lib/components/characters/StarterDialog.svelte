<script lang="ts">
	import { enhance } from '$app/forms';
	import * as Dialog from '#lib/components/ui/dialog/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AddedCallout from './AddedCallout.svelte';
	import StarterLock from './StarterLock.svelte';
	import type { StarterCard } from '#lib/server/data';

	/**
	 * The detail window of one starter character, one instance per page: the portrait large, and beside it (above it on
	 * a narrow screen) the name, band, rating, tags, the full Personality, Looks and Voice, the sample as a quotation, and
	 * the card's Add action (a locked starter shows only its line and the lock line, in grey). It stays open after an Add and shows the added state; error is the refusal of that Add.
	 * Esc, a click outside and Close call onclose; once it has gone, onclosed (the page returns focus to the card).
	 * starter stays set while it closes, so the content does not vanish during the fade-out. added is the character an
	 * Add has just made from it: the window then shows the confirmation with Start a story and Add another (onanother).
	 */
	let {
		starter,
		open,
		error = null,
		added = null,
		onanother,
		onclose,
		onclosed
	}: {
		starter: StarterCard | null;
		open: boolean;
		error?: string | null;
		added?: { id: number; name: string } | null;
		onanother?: () => void;
		onclose: () => void;
		onclosed: () => void;
	} = $props();

	/**
	 * Any dismissal (Esc, a click outside, Close) closes the window.
	 * @param next the state bits-ui asks for
	 */
	function onOpenChange(next: boolean): void {
		if (!next) onclose();
	}
</script>

<Dialog.Root open={open && starter !== null} {onOpenChange}>
	{#if starter}
		<Dialog.Content
			id="starter-dialog"
			class="max-h-[calc(100dvh-2rem)] gap-0 overflow-y-auto p-0 sm:max-w-[54rem]"
			overlayClass="starter-backdrop"
			onCloseAutoFocus={(e) => {
				e.preventDefault();
				onclosed();
			}}
		>
			<div class="starter-detail" data-starter-detail={starter.slug} data-locked={starter.locked ? '' : undefined}>
				<img class="detail-picture" src="/starters/{starter.slug}/picture" alt={starter.name} width="768" height="768" />
				<div class="detail-text">
					<Dialog.Title class="font-story pr-8 text-2xl leading-tight font-semibold">{starter.name}</Dialog.Title>
					<p class="detail-meta">
						<span>{starter.band}</span>
						{#if starter.rating === 'mature'}<span class="detail-rating" title="Written for mature stories">mature</span>{/if}
					</p>
					<span class="detail-tags">{#each starter.tags as tag (tag)}<span class="detail-tag">{tag}</span>{/each}</span>
					{#if starter.locked}
						<p class="detail-sheet">{starter.line}</p>
					{:else}
						<h3 class="detail-heading">Personality</h3>
						<p class="detail-sheet">{starter.personality}</p>
						<h3 class="detail-heading">Looks</h3>
						<p class="detail-sheet">{starter.looks}</p>
						<h3 class="detail-heading">Voice</h3>
						<p class="detail-sheet">{starter.voice}</p>
						<h3 class="detail-heading">In a story</h3>
						<blockquote class="detail-sample font-story">{starter.sample}</blockquote>
					{/if}
					<div class="detail-action">
						{#if starter.added && added && added.name === starter.name}
							<AddedCallout id={added.id} name={added.name} onanother={() => onanother?.()} />
						{:else if starter.added}
							<span class="detail-added">✓ among your characters</span>
						{:else if starter.locked}
							<StarterLock />
						{:else}
							<form method="POST" action="?/addStarter" use:enhance class="contents">
								<input type="hidden" name="slug" value={starter.slug} />
								<ActionButton label="Add to my characters" busyLabel="Adding…" variant="outline" />
							</form>
						{/if}
						{#if error}<p class="detail-error" role="alert">{error}</p>{/if}
					</div>
				</div>
			</div>
		</Dialog.Content>
	{/if}
</Dialog.Root>

<style>
	.starter-detail {
		display: grid;
		gap: 1.25rem;
		padding: 1.25rem;
	}
	@media (min-width: 48rem) {
		.starter-detail {
			grid-template-columns: 22rem minmax(0, 1fr);
			align-items: start;
		}
	}
	.detail-picture {
		justify-self: center;
		width: 100%;
		max-width: 22rem;
		height: auto;
		aspect-ratio: 1;
		object-fit: cover;
		border-radius: calc(var(--radius) + 2px);
		background: var(--muted);
	}
	[data-locked] .detail-picture {
		filter: grayscale(1);
		opacity: 0.6;
	}
	.detail-text {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		min-width: 0;
	}
	.detail-meta {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
		margin: 0;
		color: var(--muted-foreground);
		font-size: 0.78rem;
		font-weight: 600;
		letter-spacing: 0.05em;
		text-transform: uppercase;
	}
	.detail-rating {
		padding: 0 0.45rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		font-size: 0.7rem;
		font-weight: 500;
		letter-spacing: normal;
		text-transform: none;
	}
	.detail-tags {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem;
	}
	.detail-tag {
		padding: 0.05rem 0.5rem;
		border-radius: 999px;
		background: var(--muted);
		color: var(--muted-foreground);
		font-size: 0.75rem;
	}
	.detail-heading {
		margin: 0.6rem 0 0;
		color: var(--muted-foreground);
		font-size: 0.72rem;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}
	.detail-sheet {
		margin: 0;
		font-size: 0.92rem;
		line-height: 1.55;
		white-space: pre-line;
	}
	.detail-sample {
		margin: 0.15rem 0 0;
		padding: 0.1rem 0 0.1rem 0.9rem;
		border-left: 3px solid color-mix(in srgb, var(--brand) 55%, var(--border));
		font-size: 1.02rem;
		font-style: italic;
		line-height: 1.6;
		white-space: pre-line;
	}
	.detail-action {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.6rem;
		margin-top: 0.9rem;
	}
	.detail-added {
		color: var(--save-saved);
		font-size: 0.9rem;
		font-weight: 600;
	}
	.detail-error {
		margin: 0;
		color: var(--save-failed);
		font-size: 0.85rem;
	}
	/*
	 * Fades and scales in over 180 ms and out over 140 ms; the backdrop fades with it. Keyed on bits-ui's data-state
	 * (the ui kit's data-open/data-closed classes match no attribute bits-ui sets). Scale is a transform, so it composes
	 * with the centring, which uses translate.
	 */
	:global(#starter-dialog[data-state='open']) {
		animation: starter-dialog-in 180ms cubic-bezier(0.2, 0.8, 0.2, 1);
	}
	:global(#starter-dialog[data-state='closed']) {
		animation: starter-dialog-out 140ms ease-in forwards;
	}
	:global(.starter-backdrop[data-state='open']) {
		animation: starter-backdrop-in 180ms ease-out;
	}
	:global(.starter-backdrop[data-state='closed']) {
		animation: starter-backdrop-out 140ms ease-in forwards;
	}
	@keyframes -global-starter-dialog-in {
		from {
			opacity: 0;
			transform: scale(0.96);
		}
	}
	@keyframes -global-starter-dialog-out {
		to {
			opacity: 0;
			transform: scale(0.96);
		}
	}
	@keyframes -global-starter-backdrop-in {
		from {
			opacity: 0;
		}
	}
	@keyframes -global-starter-backdrop-out {
		to {
			opacity: 0;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		:global(#starter-dialog[data-state]),
		:global(.starter-backdrop[data-state]) {
			animation: none;
		}
	}
</style>
