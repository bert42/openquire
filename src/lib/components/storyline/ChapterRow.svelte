<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { confirm } from '#lib/client/confirm.svelte';
	import { deleteChapterConfirm } from '#lib/client/confirm-texts';

	type Props = {
		storyId: number;
		/** rework: the chapter has an open rework (the "reworking" badge). */
		chapter: { id: number; title: string; rework?: boolean };
		current: boolean;
		first: boolean;
		last: boolean;
	};

	/**
	 * One storyline entry: the chapter link and its move up / move down / delete buttons, which fade in on hover or
	 * keyboard focus; a chapter with an open rework carries a small "reworking" badge. They post to the story page's
	 * actions from any page that shows the storyline, and the result is applied where the user is (no navigation);
	 * delete asks first.
	 */
	let { storyId, chapter, current, first, last }: Props = $props();

	let busy = $state(false);
	let deleteButton = $state<HTMLButtonElement | null>(null);

	/** Disables the buttons while a post runs; the result refreshes the page's data in place. */
	const submit: SubmitFunction = () => {
		busy = true;
		return async ({ update }) => {
			try {
				await update({ navigate: false, reset: false });
			} finally {
				busy = false;
			}
		};
	};

	/** Asks before moving the chapter to the trash. */
	async function onDelete(): Promise<void> {
		const ok = await confirm(deleteChapterConfirm(chapter.title), { ok: 'Delete' });
		if (ok) deleteButton?.form?.requestSubmit(deleteButton);
	}
</script>

<li aria-current={current ? 'true' : undefined} aria-label={chapter.title} data-chapter={chapter.id}>
	<a href="/chapters/{chapter.id}">{chapter.title}</a>
	{#if chapter.rework}<span class="reworking" data-reworking title="A rework of this chapter is in progress">reworking</span>{/if}
	<form class="chapter-actions" method="POST" action="/stories/{storyId}?/move" use:enhance={submit}>
		<input type="hidden" name="id" value={chapter.id} />
		{#if !first}
			<button type="submit" class="chapter-action" name="direction" value="up" title="Move up" aria-label={`Move "${chapter.title}" up`} disabled={busy}>↑</button>
		{/if}
		{#if !last}
			<button type="submit" class="chapter-action" name="direction" value="down" title="Move down" aria-label={`Move "${chapter.title}" down`} disabled={busy}>↓</button>
		{/if}
		<button
			bind:this={deleteButton}
			type="submit"
			class="chapter-action"
			formaction="/stories/{storyId}?/delete"
			title="Delete"
			aria-label={`Delete "${chapter.title}"`}
			disabled={busy}
			onclick={(e) => {
				e.preventDefault();
				void onDelete();
			}}>✕</button
		>
	</form>
</li>

<style>
	li {
		counter-increment: chapter;
		display: flex;
		align-items: center;
		gap: 0.35rem;
		padding: 0.15rem 0.35rem;
		border-radius: 6px;
	}
	li::before {
		content: counter(chapter) '.';
		min-width: 1.4em;
		color: var(--muted-foreground);
		font-size: 0.85em;
	}
	li[aria-current='true'] {
		background: var(--muted);
		font-weight: 600;
	}
	a {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		color: inherit;
		text-decoration: none;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	a:hover {
		text-decoration: underline;
	}
	.reworking {
		flex: none;
		padding: 0 0.4rem;
		border: 1px solid color-mix(in srgb, var(--brand) 45%, var(--border));
		border-radius: 999px;
		background: color-mix(in srgb, var(--brand) 10%, transparent);
		color: var(--brand);
		font-family: var(--font-ui);
		font-size: 0.65rem;
		font-weight: 500;
		line-height: 1.4;
	}
	/* Move/delete stay in the tab order; they only fade in on hover or keyboard focus. */
	.chapter-actions {
		display: inline-flex;
		opacity: 0;
		font-family: var(--font-ui);
		transition: opacity 0.15s ease;
	}
	li:hover .chapter-actions,
	li:focus-within .chapter-actions {
		opacity: 1;
	}
	/* Touch screens have no hover: always show them. */
	@media (hover: none) {
		.chapter-actions {
			opacity: 1;
		}
	}
	.chapter-action {
		display: inline-grid;
		place-items: center;
		width: 1.5rem;
		height: 1.5rem;
		border-radius: 6px;
		font-size: 0.75rem;
		color: var(--muted-foreground);
		cursor: pointer;
	}
	.chapter-action:hover {
		background: var(--muted);
		color: var(--foreground);
	}
	.chapter-action:disabled {
		cursor: progress;
		opacity: 0.5;
	}
</style>
