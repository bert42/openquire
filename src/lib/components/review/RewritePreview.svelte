<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import Markdown from '#lib/components/Markdown.svelte';
	import { wordDiff } from '#lib/client/word-diff';
	import { modEnter } from '#lib/client/keys';
	import type { RefusalView } from '#lib/results/scopes';

	type Tab = 'new' | 'changes' | 'original';
	type Props = {
		rewrite: { id: number; from: number; to: number; instruction: string; original: string; text: string; html: string };
		/** The writer is still writing: the New view shows the streamed text as plain text. */
		live: boolean;
		/** What has streamed so far (while live). */
		streamed: string;
		/** Why the generation failed (or the stream was lost); Use this is not offered then. */
		failure?: string | null;
		/** The generation was stopped before it finished. */
		stopped?: boolean;
		/** The refusal of the last rewrite action. */
		refusal?: RefusalView | null;
		submit: SubmitFunction;
		stop: () => Promise<'fail' | void>;
		/** The request of the rewrite's run ("what was sent"), when there is one. */
		sentHref?: string | null;
	};

	/**
	 * The writer's rewrite of a paragraph run, in place of the run (option 1, "Preview first"): nothing changes until
	 * Use this. Header with the run's size and the instruction (editable inline for Try again); tabs New (rendered;
	 * plain streamed text while live), Changes (a word diff against the original, the default once finished) and
	 * Original; Use this, Try again, Discard, a quiet "what was sent" link to the run's request, and Stop while
	 * streaming. A failed run shows why and offers Try again and Discard.
	 */
	let { rewrite, live, streamed, failure = null, stopped = false, refusal = null, submit, stop, sentHref = null }: Props = $props();

	const count = $derived(rewrite.to - rewrite.from + 1);
	const text = $derived(live ? streamed : rewrite.text);
	/** The tab the user chose; until then New while streaming, Changes once finished. */
	let chosen = $state<Tab | null>(null);
	const tab = $derived<Tab>(chosen ?? (live || failure ? 'new' : 'changes'));
	const diff = $derived(tab === 'changes' ? wordDiff(rewrite.original, text) : []);
	const canUse = $derived(!live && !failure && rewrite.text.trim() !== '');

	/** The instruction Try again sends; the pencil makes it editable. (The page renders a new preview per rewrite.) */
	let instruction = $state(untrack(() => rewrite.instruction));
	let editingInstruction = $state(false);
	let instructionBox = $state<HTMLInputElement | null>(null);
	let retryForm = $state<HTMLFormElement | null>(null);

	/** The pencil: the instruction becomes a box, focused. */
	async function editInstruction(): Promise<void> {
		editingInstruction = true;
		await tick();
		instructionBox?.focus();
	}

	const TABS: { id: Tab; label: string }[] = [
		{ id: 'new', label: 'New' },
		{ id: 'changes', label: 'Changes' },
		{ id: 'original', label: 'Original' }
	];
</script>

<section class="rewrite-preview" id="rewrite-preview" data-live={live ? '' : undefined} aria-label="Writer's rewrite">
	<header class="rp-head">
		<div class="rp-what">
			<span class="rp-title">Writer's rewrite of {count} {count === 1 ? 'paragraph' : 'paragraphs'}</span>
			{#if editingInstruction}
				<input
					bind:this={instructionBox}
					bind:value={instruction}
					use:modEnter={() => retryForm?.requestSubmit()}
					class="rp-instruction-box"
					aria-label="What should the writer change?"
					placeholder="What should the writer change?"
					autocomplete="off"
				/>
			{:else}
				<span class="rp-said">
					{#if rewrite.instruction}<span>“<span class="rp-instruction">{rewrite.instruction}</span>”</span>{:else}<span class="rp-instruction">no instruction</span>{/if}
					<button type="button" class="rp-pencil" aria-label="Edit instruction" title="Edit the instruction for Try again" onclick={editInstruction}><PencilIcon aria-hidden="true" /></button>
				</span>
			{/if}
		</div>
		<div class="rp-tabs" role="tablist" aria-label="View">
			{#each TABS as t (t.id)}
				<button type="button" role="tab" aria-selected={tab === t.id} class="rp-tab" onclick={() => (chosen = t.id)}>{t.label}</button>
			{/each}
		</div>
	</header>

	<div class="rp-body story-text" role="tabpanel">
		{#if tab === 'new'}
			{#if live}
				<p class="rp-streaming">{streamed}<span class="rp-caret" aria-hidden="true"></span></p>
			{:else if rewrite.text.trim() !== ''}
				<Markdown html={rewrite.html} class="chapter-text rp-prose" />
			{:else}
				<p class="muted rp-empty">The writer returned nothing.</p>
			{/if}
		{:else if tab === 'changes'}
			<p class="rp-diff">{#each diff as part, i (i)}{#if part.op === 'del'}<del>{part.text}</del>{:else if part.op === 'ins'}<ins>{part.text}</ins>{:else}{part.text}{/if}{/each}</p>
		{:else}
			<p class="rp-diff">{rewrite.original}</p>
		{/if}
	</div>

	{#if failure}<p class="error rp-failure" role="alert">{failure}</p>{/if}
	{#if stopped && !failure}<p class="muted rp-note">Stopped before the writer finished.</p>{/if}

	<div class="rp-actions">
		{#if canUse}
			<form method="post" action="?/useRewrite" use:enhance={submit} class="contents">
				<input type="hidden" name="rewrite" value={rewrite.id} />
				<ActionButton label="Use this" busyLabel="Using…" size="sm" />
			</form>
		{/if}
		<form method="post" action="?/retryRewrite" use:enhance={submit} bind:this={retryForm} class="contents">
			<input type="hidden" name="rewrite" value={rewrite.id} />
			<input type="hidden" name="instruction" value={instruction} />
			<ActionButton label="Try again" busyLabel="Starting…" variant="outline" size="sm" model />
		</form>
		<form method="post" action="?/discardRewrite" use:enhance={submit} class="contents">
			<input type="hidden" name="rewrite" value={rewrite.id} />
			<ActionButton label="Discard" busyLabel="Discarding…" variant="ghost" size="sm" />
		</form>
		<span class="rp-spacer"></span>
		{#if sentHref}<a class="rp-sent" href={sentHref}>what was sent</a>{/if}
		{#if live}
			<ActionButton label="■ Stop" busyLabel="Stopping…" variant="outline" size="sm" onclick={stop} />
		{/if}
	</div>
	<ErrorSlot error={refusal?.error} link={refusal?.link} />
	<p class="rp-hint">Decide on the rewrite first: use it, try again or discard it.</p>
</section>

<style>
	.rewrite-preview {
		margin: 0.25rem 0 1.15rem;
		padding: 0.75rem 0.9rem 0.65rem;
		border: 1px solid color-mix(in srgb, var(--brand) 70%, var(--border));
		border-radius: calc(var(--radius) - 2px);
		background: color-mix(in srgb, var(--brand) 5%, var(--card));
		font-family: var(--font-ui);
	}
	.rp-head {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		justify-content: space-between;
		gap: 0.5rem 1rem;
		margin-bottom: 0.6rem;
		font-size: 0.8rem;
	}
	.rp-what {
		display: flex;
		flex: 1 1 16rem;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem 0.5rem;
		min-width: 0;
	}
	.rp-title {
		font-weight: 600;
	}
	.rp-said {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		min-width: 0;
		color: var(--muted-foreground);
		overflow-wrap: anywhere;
	}
	.rp-pencil {
		display: inline-grid;
		flex: none;
		place-items: center;
		width: 1.4rem;
		height: 1.4rem;
		border-radius: 999px;
		color: var(--muted-foreground);
	}
	.rp-pencil:hover {
		background: var(--muted);
		color: var(--foreground);
	}
	.rp-pencil :global(svg) {
		width: 0.75rem;
		height: 0.75rem;
	}
	.rp-instruction-box {
		flex: 1 1 14rem;
		min-width: 0;
		height: 1.8rem;
		padding: 0 0.55rem;
		border: 1px solid var(--border);
		border-radius: calc(var(--radius) - 4px);
		background: var(--card);
		color: var(--foreground);
		font-size: 0.8rem;
		outline: none;
	}
	.rp-instruction-box:focus-visible {
		border-color: var(--brand);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--brand) 25%, transparent);
	}
	.rp-tabs {
		display: inline-flex;
		gap: 0.15rem;
		padding: 0.15rem;
		border-radius: calc(var(--radius) - 4px);
		background: color-mix(in srgb, var(--muted) 70%, transparent);
	}
	.rp-tab {
		padding: 0.1rem 0.6rem;
		border-radius: calc(var(--radius) - 6px);
		color: var(--muted-foreground);
		font-size: 0.75rem;
	}
	.rp-tab[aria-selected='true'] {
		background: var(--card);
		color: var(--foreground);
		font-weight: 600;
		box-shadow: 0 1px 2px rgb(0 0 0 / 0.08);
	}
	.rp-body {
		font-size: 18px;
		line-height: 1.72;
		overflow-wrap: anywhere;
	}
	.rp-body :global(.rp-prose) {
		max-width: none;
		font-size: inherit;
		line-height: inherit;
	}
	.rp-body :global(.rp-prose > :last-child) {
		margin-bottom: 0.4em;
	}
	.rp-diff,
	.rp-streaming {
		margin: 0 0 0.4em;
		white-space: pre-wrap;
	}
	.rp-diff del {
		background: var(--diff-del-bg);
		color: var(--diff-del-fg);
	}
	.rp-diff ins {
		background: var(--diff-ins-bg);
		color: var(--diff-ins-fg);
		text-decoration: none;
	}
	.rp-caret {
		display: inline-block;
		width: 0.45em;
		height: 1em;
		margin-left: 0.1em;
		vertical-align: -0.12em;
		background: var(--brand);
		animation: rp-blink 1s steps(2, start) infinite;
	}
	.rp-failure,
	.rp-note {
		margin: 0.35rem 0 0;
		font-size: 0.85rem;
	}
	.rp-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.35rem;
		margin-top: 0.6rem;
	}
	.rp-spacer {
		flex: 1;
	}
	.rp-sent {
		color: var(--muted-foreground);
		font-size: 0.75rem;
		text-decoration: underline;
	}
	.rewrite-preview :global(.error-slot) {
		margin-top: 0.35rem;
		font-size: 0.85rem;
	}
	.rp-hint {
		margin: 0.5rem 0 0;
		color: var(--muted-foreground);
		font-size: 0.75rem;
	}
	@keyframes rp-blink {
		to {
			visibility: hidden;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.rp-caret {
			animation: none;
		}
	}
</style>
