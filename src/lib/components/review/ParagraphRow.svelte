<script lang="ts">
	import type { Snippet } from 'svelte';
	import CheckIcon from '@lucide/svelte/icons/check';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import Markdown from '#lib/components/Markdown.svelte';
	import { highlight, type Mark } from '#lib/client/highlight';

	type Props = {
		paragraph: { n: number; html: string };
		/** The findings to underline in this paragraph. */
		marks: Mark[];
		/** First and last row: the paper's top and bottom edge. */
		first?: boolean;
		last?: boolean;
		/** The open card belongs to this paragraph. */
		active?: boolean;
		/** The paragraph is picked for a rewrite. */
		selected?: boolean;
		/** Offer the gutter button (select) and the pencil (edit, also on double-click). */
		tools?: boolean;
		/** The row stands for a rewrite of a paragraph run (its body is the preview). */
		rewriteRow?: boolean;
		/** Which of the marks were found in the rendered paragraph. */
		onlocated?: (ids: number[]) => void;
		/** An underline was clicked. */
		onpick?: (id: number) => void;
		/** Some paragraph is picked: every gutter button stays in view, since a click on one grows the run. */
		picking?: boolean;
		/** The gutter button was pressed; extend: with Shift, to grow the selection into a run. */
		onselect?: (extend: boolean) => void;
		/** The pencil was pressed, or the paragraph double-clicked. */
		onedit?: () => void;
		/** Shown instead of the rendered paragraph (the edit box, or the rewrite preview). */
		body?: Snippet;
		/** Shown under the paragraph in the text column (the selection bar under the last paragraph of a run). */
		below?: Snippet;
		/** The right cell: this paragraph's finding cards (and the screen's notices on the first row). */
		notes?: Snippet;
	};

	/**
	 * One row of the review grid: the paragraph rendered in the story font on the left, with its findings' numbered
	 * underlines, and its finding cards on the right. With tools, a round button in the left gutter selects the paragraph
	 * and a pencil on the right edits it; both show on hover (the gutter button stays while selected, and all of them
	 * stay, dimmed, while any paragraph is picked). The notes sit in an inner block that the grid's stackNotes action
	 * places, so they never stretch the row.
	 */
	let {
		paragraph,
		marks,
		first = false,
		last = false,
		active = false,
		selected = false,
		tools = false,
		picking = false,
		rewriteRow = false,
		onlocated,
		onpick,
		onselect,
		onedit,
		body,
		below,
		notes
	}: Props = $props();
</script>

<div
	class="para-row"
	class:first
	class:last
	class:active
	class:selected
	class:picking
	data-paragraph={paragraph.n}
	data-rewrite-row={rewriteRow ? '' : undefined}
	id={rewriteRow ? 'rewrite-row' : `para-${paragraph.n}`}
>
	<div class="para-text">
		<div class="para-wrap">
			{#if body}
				{@render body()}
			{:else}
				<!-- a new text renders afresh, with its underlines re-done on the new paragraph -->
				{#key paragraph.html}
					<!-- svelte-ignore a11y_no_static_element_interactions (the pencil is the keyboard path) -->
					<div class="para-body" use:highlight={{ marks, onlocated, onpick }} ondblclick={tools ? () => onedit?.() : undefined}>
						<Markdown html={paragraph.html} class="chapter-text para-prose" />
					</div>
				{/key}
				{#if tools}
					<button
						type="button"
						class="para-tool para-select"
						aria-label="Select paragraph {paragraph.n}"
						aria-pressed={selected}
						title={selected ? 'Take out of the selection' : picking ? 'Add the paragraphs up to here' : 'Select for a rewrite; click more paragraphs to add them'}
						onclick={(e) => onselect?.(e.shiftKey)}
					>
						{#if selected}<CheckIcon aria-hidden="true" />{/if}
					</button>
					<button type="button" class="para-tool para-edit" aria-label="Edit paragraph {paragraph.n}" title="Edit by hand" onclick={() => onedit?.()}>
						<PencilIcon aria-hidden="true" />
					</button>
				{/if}
			{/if}
		</div>
		{@render below?.()}
	</div>
	<!-- the inner block is what stackNotes moves: beside the text it is out of the row's height -->
	<div class="para-notes"><div class="para-notes-inner">{@render notes?.()}</div></div>
</div>

<style>
	/* Columns come from the page (--review-cols), so every row lines up; the left cells together read as one sheet. */
	.para-row {
		display: grid;
		grid-template-columns: var(--review-cols, minmax(0, 3fr) minmax(0, 2fr));
		column-gap: var(--review-gap, 2rem);
		scroll-margin-top: calc(var(--review-bar-h, 4rem) + 1rem);
	}
	.para-text {
		padding: 0.15rem clamp(1.25rem, 4vw, 3.5rem);
		border-inline: 1px solid var(--border);
		background: var(--card);
	}
	.first .para-text {
		padding-top: 2.75rem;
		border-top: 1px solid var(--border);
		border-radius: var(--radius) var(--radius) 0 0;
	}
	.last .para-text {
		padding-bottom: 2.25rem;
		border-bottom: 1px solid var(--border);
		border-radius: 0 0 var(--radius) var(--radius);
	}
	.first.last .para-text {
		border-radius: var(--radius);
	}
	.para-wrap {
		position: relative;
		max-width: 66ch;
		margin-inline: auto;
	}
	/* The paragraph of the open card: a rule in the margin beside the paragraph itself (not the whole row). */
	.para-body {
		position: relative;
		border-radius: 3px;
		transition: background-color 0.15s ease;
	}
	.para-body::before {
		content: '';
		position: absolute;
		top: 0.25em;
		bottom: 0.25em;
		left: -1.1rem;
		width: 3px;
		border-radius: 3px;
		background: var(--brand);
		opacity: 0;
		transition: opacity 0.2s ease;
	}
	.active .para-body::before,
	.selected .para-body::before {
		opacity: 1;
	}
	/* Picked for a rewrite: tinted, with the rule in the margin (mockup B). */
	.selected .para-body {
		background: color-mix(in srgb, var(--brand) 11%, transparent);
		box-shadow: 0 0 0 0.35rem color-mix(in srgb, var(--brand) 11%, transparent);
	}
	.para-tool {
		position: absolute;
		top: 0.3em;
		display: grid;
		place-items: center;
		width: 1.6rem;
		height: 1.6rem;
		border-radius: 999px;
		color: var(--muted-foreground);
		opacity: 0;
		transition:
			opacity 0.15s ease,
			background-color 0.15s ease,
			color 0.15s ease;
	}
	.para-tool :global(svg) {
		width: 0.85rem;
		height: 0.85rem;
	}
	.para-select {
		left: -2.6rem;
		border: 1.5px solid color-mix(in srgb, var(--muted-foreground) 55%, transparent);
	}
	.para-select[aria-pressed='true'] {
		border-color: var(--brand);
		background: var(--brand);
		color: #fff;
		opacity: 1;
	}
	.para-edit {
		right: -2.4rem;
	}
	.para-tool:hover {
		color: var(--foreground);
		background: var(--muted);
	}
	.para-select[aria-pressed='true']:hover {
		background: color-mix(in srgb, var(--brand) 85%, black);
		color: #fff;
	}
	.picking .para-select {
		opacity: 0.6;
	}
	.para-select[aria-pressed='true'],
	.para-row:hover .para-tool,
	.para-tool:focus-visible {
		opacity: 1;
	}
	@media (hover: none) {
		.para-tool {
			opacity: 0.6;
		}
	}
	.para-text :global(.para-prose) {
		max-width: none;
		font-size: 18px;
		line-height: 1.72;
	}
	.para-text :global(.para-prose > :last-child) {
		margin-bottom: 1.05em;
	}
	.para-text :global(.para-prose blockquote) {
		margin: 0 0 1em;
		padding-left: 1em;
		border-left: 3px solid var(--border);
		color: var(--muted-foreground);
	}
	.para-text :global(.para-prose :is(ul, ol)) {
		margin: 0 0 1em;
		padding-left: 1.5em;
		list-style: disc;
	}
	.para-text :global(.para-prose hr) {
		margin: 1.5em auto;
		width: 30%;
		border: 0;
		border-top: 1px solid var(--border);
	}
	.para-notes {
		position: relative;
	}
	.para-notes-inner {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		padding: 0.35rem 0 0.75rem;
	}
	.para-notes-inner:empty {
		display: none;
	}
	.first .para-notes-inner {
		padding-top: 2.25rem;
	}
	/* Beside the text the notes do not count for the row's height (a tall card left a gap under a short paragraph);
	   stackNotes on the grid moves each block down past the one before it and makes room under the last row. */
	@media (min-width: 900px) {
		/* a later row's empty cell lies over a card that reaches down from the row above: clicks go through it */
		:global([data-stacked]) .para-notes {
			pointer-events: none;
		}
		:global([data-stacked]) .para-notes-inner {
			pointer-events: auto;
			position: absolute;
			inset-inline: 0;
			top: var(--note-shift, 0px);
		}
		:global([data-stacked]) .para-row.last {
			margin-bottom: var(--notes-overflow, 0px);
		}
	}
	@media (max-width: 899px) {
		.para-row {
			grid-template-columns: minmax(0, 1fr);
		}
		.para-notes:has(> .para-notes-inner:empty) {
			display: none;
		}
		.para-notes-inner,
		.first .para-notes-inner {
			padding: 0.25rem 0 0.75rem;
		}
	}
</style>
