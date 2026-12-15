<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import { Button } from '#lib/components/ui/button/index';
	import { autogrow } from '#lib/client/autogrow';
	import type { SuggestionView } from '#lib/server/data';

	type Refusal = { error?: string; link?: { href: string; label: string } };
	type Props = {
		suggestion: SuggestionView;
		/** Where an add goes ("under X", "new section X", "at the end"), read by the server from the notes now. */
		where?: string;
		/** The refusal of this card's last action. */
		refusal?: Refusal | null;
		/** The run is still live, or the page is re-reading it. */
		disabled?: boolean;
		/** Notes the result of the card's actions (the page re-reads). */
		onresult?: () => void;
		/** Opens the card in its edit state (the dev kit's gallery). */
		editingInitially?: boolean;
	};

	/**
	 * One suggestion on the notes: its number, what it does and where, its reason and the change as a diff (old line
	 * struck, new line inserted), with Apply and Skip. Edit opens a one-line growing field; Apply sends the edited line.
	 * A line the notes no longer hold says so and offers only Skip, with the new text shown selectable. An applied one is
	 * collapsed with a ✓; a skipped one collapsed as skipped.
	 */
	let { suggestion, where = '', refusal = null, disabled = false, onresult, editingInitially = false }: Props = $props();

	const OP_LABEL: Record<SuggestionView['op'], string> = { add: 'Add', replace: 'Replace', remove: 'Remove' };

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

	/** An Apply or Skip form: the result is noted and the page re-read. */
	const formSubmit: SubmitFunction = () => async ({ update }) => {
		onresult?.();
		await update({ reset: false });
	};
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
		<span class="sc-badge" aria-label="Suggestion {suggestion.n}">{suggestion.n}</span>
		<span class="sc-op">{OP_LABEL[suggestion.op]}{#if suggestion.op === 'add' && where}{' '}<span class="sc-where">{where}</span>{/if}</span>
		{#if applied}<span class="sc-done" title="Applied">✓ applied</span>{/if}
		{#if skipped}<span class="sc-skipped">skipped</span>{/if}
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

		{#if editing}
			<form method="post" action="?/apply" use:enhance={formSubmit} class="sc-edit">
				<input type="hidden" name="suggestion" value={suggestion.id} />
				<textarea bind:this={box} bind:value={draft} name="text" rows="1" class="story-text" use:autogrow aria-label="The new line"></textarea>
				<div class="sc-actions">
					<ActionButton label="Apply" busyLabel="Applying…" size="sm" disabled={!draft.trim()} />
					<Button variant="ghost" size="sm" type="button" onclick={() => (editing = false)}>Cancel</Button>
				</div>
			</form>
		{:else}
			{#if !suggestion.applicable}
				<p class="sc-gone">This line is no longer in the notes.</p>
				{#if suggestion.next}<p class="sc-next story-text">{suggestion.next}</p>{/if}
			{/if}
			<div class="sc-actions">
				<form method="post" action="?/apply" use:enhance={formSubmit} class="contents">
					<input type="hidden" name="suggestion" value={suggestion.id} />
					<ActionButton label="Apply" busyLabel="Applying…" size="sm" />
				</form>
				{#if suggestion.applicable && suggestion.op !== 'remove'}
					<Button variant="outline" size="sm" onclick={() => void edit()}>Edit</Button>
				{/if}
				<form method="post" action="?/skip" use:enhance={formSubmit} class="contents">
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

	<ErrorSlot error={refusal?.error} link={refusal?.link} />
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
	.sc-done {
		margin-left: auto;
		color: var(--save-saved);
		font-size: 0.75rem;
		font-weight: 600;
	}
	.sc-skipped {
		margin-left: auto;
		color: var(--muted-foreground);
		font-size: 0.75rem;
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
	.sc-fold-body {
		margin-top: 0.25rem;
		opacity: 0.8;
	}
	.suggestion-card :global(.error-slot) {
		margin-top: 0.35rem;
		font-size: 0.8rem;
	}
</style>
