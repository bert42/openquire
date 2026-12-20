<script lang="ts" module>
	import type { SuggestionView } from '#lib/server/data';

	/** What a card needs of a suggestion: the notes' SuggestionView, or a cast suggestion with its new text as next. */
	export type CardSuggestion = Pick<SuggestionView, 'id' | 'op' | 'old' | 'next' | 'reason' | 'state' | 'applicable'> & {
		/** Its number on the screen, shown as a badge when given. */
		n?: number;
	};
</script>

<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { enhance, type ActionResult } from '$app/forms';
	import { submitting } from '#lib/client/results.svelte';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import { Button } from '#lib/components/ui/button/index';
	import { autogrow } from '#lib/client/autogrow';
	import type { RefusalView } from '#lib/results/scopes';

	type Props = {
		suggestion: CardSuggestion;
		/** Where an add goes ("under X", "new section X", "at the end"), read by the server from the notes now. */
		where?: string;
		/** Where the change lands, shown in the head for every op (the cast's "Looks · every story"). */
		place?: string;
		/** What a pending card that cannot be applied says. */
		goneText?: string;
		/** A card that cannot be applied shows the new text under goneText, selectable (to copy by hand). */
		showNextWhenGone?: boolean;
		/** A card that cannot be applied still offers Apply (the server says why it refuses); off: only Skip. */
		applyWhenGone?: boolean;
		/** Edit is offered (the page's apply action takes an edited text). */
		editable?: boolean;
		/** The page's actions for Apply and Skip. */
		applyAction?: string;
		skipAction?: string;
		/** More lines under a pending card's reason (the cast's chapter and the other stories it reaches). */
		details?: Snippet;
		/**
		 * Awaited before an Apply goes out (the page saves typing the apply must work on); false cancels the Apply and the
		 * card shows blockedText.
		 */
		beforeApply?: () => Promise<boolean>;
		/** What the card says when beforeApply cancelled an Apply. */
		blockedText?: string;
		/** Called after an Apply's result was applied (the page re-read), whatever it was; not after a cancelled one. */
		afterApply?: (result: ActionResult) => void;
		/** The refusal of this card's last action. */
		refusal?: RefusalView | null;
		/** The run is still live, or the page is re-reading it. */
		disabled?: boolean;
		/** Notes the result of the card's actions (the page re-reads). */
		onresult?: () => void;
		/** Opens the card in its edit state (the dev kit's gallery). */
		editingInitially?: boolean;
	};

	/**
	 * One suggestion on the notes (or, with place, goneText and the cast's actions, on a cast member's text): its number,
	 * what it does and where, its reason and the change as a diff (old line struck, new line inserted), with Apply and
	 * Skip. Edit opens a one-line growing field; Apply sends the edited line. A line the text no longer holds says so
	 * (goneText), with the new text shown selectable unless showNextWhenGone is off, and offers Apply only with
	 * applyWhenGone. An applied or skipped one is collapsed, its state said once in the fold's summary.
	 */
	let {
		suggestion,
		where = '',
		place = '',
		goneText = 'This line is no longer in the notes.',
		showNextWhenGone = true,
		applyWhenGone = true,
		editable = true,
		applyAction = '?/apply',
		skipAction = '?/skip',
		details,
		beforeApply,
		blockedText = 'Nothing was applied.',
		afterApply,
		refusal = null,
		disabled = false,
		onresult,
		editingInitially = false,
	}: Props = $props();

	const OP_LABEL: Record<CardSuggestion['op'], string> = { add: 'Add', replace: 'Replace', remove: 'Remove' };

	const pending = $derived(suggestion.state === 'pending');
	const applied = $derived(suggestion.state === 'applied');
	const skipped = $derived(suggestion.state === 'skipped');
	let editing = $state(untrack(() => editingInitially));
	let draft = $state(untrack(() => (editingInitially ? suggestion.next : '')));
	let box = $state<HTMLTextAreaElement | null>(null);

	/** Starts editing: the field holds the proposed line and takes the focus. */
	async function edit(): Promise<void> {
		draft = suggestion.next;
		editing = true;
		await new Promise((r) => setTimeout(r)); // after the field is in the DOM
		box?.focus();
		box?.setSelectionRange(draft.length, draft.length);
	}

	/** beforeApply refused the last Apply: the card says blockedText until the next one. */
	let blocked = $state(false);

	/** An Apply form: beforeApply is awaited first (false cancels); the result is noted and the page re-read. */
	const applySubmit = submitting({
		before: async () => {
			blocked = false;
			const ok = (await beforeApply?.()) !== false;
			blocked = !ok;
			return ok;
		},
		onResult: () => onresult?.(),
		after: (result) => afterApply?.(result),
	});
	/** A Skip form: the result is noted and the page re-read. */
	const skipSubmit = submitting({ onResult: () => onresult?.() });
</script>

<article
	class="suggestion-card"
	data-suggestion-card={suggestion.id}
	data-state={suggestion.state}
	data-op={suggestion.op}
	data-applicable={pending && suggestion.applicable ? '' : undefined}
	inert={disabled || undefined}
>
	<header class="sc-head">
		{#if suggestion.n !== undefined}<span class="sc-badge" aria-label="Suggestion {suggestion.n}">{suggestion.n}</span>{/if}
		{#if place}<span class="sc-place">{place}</span>{/if}
		<span class="sc-op">{OP_LABEL[suggestion.op]}{#if suggestion.op === 'add' && where}{' '}<span class="sc-where">{where}</span>{/if}</span>
	</header>

	{#if pending}
		{#if suggestion.op === 'add'}
			<div class="sc-diff story-text"><ins>{suggestion.next}</ins></div>
		{:else if suggestion.op === 'remove'}
			<div class="sc-diff story-text"><del>{suggestion.old}</del></div>
		{:else}
			<div class="sc-diff story-text">
				<del>{suggestion.old}</del>
				{#if suggestion.next}<ins>{suggestion.next}</ins>{/if}
			</div>
		{/if}
		{#if suggestion.reason}<p class="sc-reason">{suggestion.reason}</p>{/if}
		{@render details?.()}

		{#if editing}
			<form method="post" action={applyAction} use:enhance={applySubmit} class="sc-edit">
				<input type="hidden" name="suggestion" value={suggestion.id} />
				<textarea bind:this={box} bind:value={draft} name="text" rows="1" class="story-text" use:autogrow aria-label="The new line"></textarea>
				<div class="sc-actions">
					<ActionButton label="Apply" busyLabel="Applying…" size="sm" disabled={!draft.trim()} />
					<Button variant="ghost" size="sm" type="button" onclick={() => (editing = false)}>Cancel</Button>
				</div>
			</form>
		{:else}
			{#if !suggestion.applicable}
				<p class="sc-gone">{goneText}</p>
				{#if showNextWhenGone && suggestion.next}<p class="sc-next story-text">{suggestion.next}</p>{/if}
			{/if}
			<div class="sc-actions">
				{#if suggestion.applicable || applyWhenGone}
					<form method="post" action={applyAction} use:enhance={applySubmit} class="contents">
						<input type="hidden" name="suggestion" value={suggestion.id} />
						<ActionButton label="Apply" busyLabel="Applying…" size="sm" />
					</form>
				{/if}
				{#if editable && suggestion.applicable && suggestion.op !== 'remove'}
					<Button variant="outline" size="sm" onclick={() => void edit()}>Edit</Button>
				{/if}
				<form method="post" action={skipAction} use:enhance={skipSubmit} class="contents">
					<input type="hidden" name="suggestion" value={suggestion.id} />
					<ActionButton label="Skip" busyLabel="Skipping…" variant="ghost" size="sm" />
				</form>
			</div>
		{/if}
	{:else}
		<details class="sc-fold">
			<summary>{applied ? '✓ applied' : 'skipped'}</summary>
			<div class="sc-fold-body">
				{#if suggestion.op !== 'add'}<div class="sc-diff story-text"><del>{suggestion.old}</del></div>{/if}
				{#if suggestion.op !== 'remove' && suggestion.next}<div class="sc-diff story-text"><ins>{suggestion.next}</ins></div>{/if}
				{#if suggestion.reason}<p class="sc-reason">{suggestion.reason}</p>{/if}
			</div>
		</details>
	{/if}

	<ErrorSlot error={blocked ? blockedText : refusal?.error} link={blocked ? undefined : refusal?.link} />
</article>

<style>
	.suggestion-card {
		padding: 0.7rem 0.85rem 0.6rem;
		border: 1px solid var(--border);
		border-radius: calc(var(--radius) - 2px);
		background: var(--card);
		font-size: 0.875rem;
		line-height: 1.45;
	}
	.suggestion-card[data-state='applied'],
	.suggestion-card[data-state='skipped'] {
		padding-block: 0.45rem;
		background: transparent;
	}
	.suggestion-card[inert] {
		opacity: 0.45;
	}
	.sc-head {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin-bottom: 0.2rem;
	}
	.sc-badge {
		display: inline-grid;
		flex: none;
		place-items: center;
		min-width: 1.25rem;
		height: 1.25rem;
		padding: 0 0.3rem;
		border-radius: 999px;
		background: var(--brand);
		color: #fff;
		font-size: 0.7rem;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.sc-place {
		font-size: 0.8rem;
		font-weight: 600;
	}
	.sc-op {
		color: var(--muted-foreground);
		font-size: 0.68rem;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}
	.sc-where {
		color: var(--foreground);
		text-transform: none;
		letter-spacing: 0;
		font-weight: 500;
	}
	.sc-diff {
		margin-top: 0.35rem;
		font-size: 0.95rem;
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	.sc-diff del {
		background: var(--diff-del-bg);
		color: var(--diff-del-fg);
	}
	.sc-diff ins {
		background: var(--diff-ins-bg);
		color: var(--diff-ins-fg);
		text-decoration: none;
	}
	.sc-reason {
		margin-top: 0.3rem;
		color: color-mix(in srgb, var(--foreground) 80%, var(--muted-foreground));
		font-size: 0.85rem;
		overflow-wrap: anywhere;
	}
	.sc-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem;
		margin: 0.4rem 0 0 -0.4rem;
	}
	.sc-edit {
		margin-top: 0.4rem;
	}
	.sc-edit textarea {
		width: 100%;
		field-sizing: content;
		min-height: 2.2rem;
		resize: none;
	}
	.sc-gone {
		margin-top: 0.35rem;
		color: var(--muted-foreground);
		font-size: 0.8rem;
		font-style: italic;
	}
	.sc-next {
		margin-top: 0.25rem;
		user-select: text;
	}
	.sc-fold {
		margin-top: 0.15rem;
	}
	.sc-fold summary {
		cursor: pointer;
		color: var(--muted-foreground);
		font-size: 0.78rem;
	}
	.suggestion-card[data-state='applied'] .sc-fold summary {
		color: var(--save-saved);
		font-weight: 600;
	}
	.sc-fold-body {
		margin-top: 0.25rem;
		opacity: 0.8;
	}
	.suggestion-card :global(.error-slot) {
		margin-top: 0.35rem;
		font-size: 0.8rem;
	}
</style>
