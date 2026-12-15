<script lang="ts">
	import { enhance, type ActionResult, type SubmitFunction } from '$app/forms';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import { Button } from '#lib/components/ui/button/index';
	import type { FindingView } from '#lib/server/data';

	type Refusal = { error?: string; link?: { href: string; label: string } };
	type Props = {
		finding: FindingView;
		/** This is the open card (one at a time). */
		open?: boolean;
		/** Show the quoted words: the highlight could not find them in the text. */
		showQuote?: boolean;
		/** The refusal of this card's last action. */
		refusal?: Refusal | null;
		/** Nothing can be done right now (the editor is reading). */
		disabled?: boolean;
		/** The card (or its Show fix) was clicked. */
		onopen?: () => void;
		/** Rewrite with writer: the page selects the finding's paragraph and prefills the instruction. */
		onrewrite?: () => void;
		/** Notes the result of the card's actions. */
		onresult?: (result: ActionResult) => void;
	};

	/**
	 * One finding of the editor beside its paragraph: number badge in its category's colour, category, title and
	 * explanation (all editor text shown as text, never as HTML). One the editor was in doubt about says "possible" and has
	 * a dotted border. Collapsed it offers Show fix and Keep as is; open, the
	 * patch as a diff (quote struck, patch inserted) with Apply patch, Rewrite with writer (when the page offers it) and
	 * Keep as is. Outdated: greyed with "text
	 * changed, check again", only Keep as is. A finding whose quote is not in the text shows the quote and no Apply patch. Fixed: collapsed with a ✓. Kept: Report again. Refusals show on the card.
	 */
	let { finding, open = false, showQuote = false, refusal = null, disabled = false, onopen, onrewrite, onresult }: Props = $props();

	const LABEL: Record<FindingView['category'], string> = {
		physical_state: 'Physical state',
		count: 'Count',
		voice: 'Voice',
		continuity: 'Continuity',
		other: 'Other'
	};

	const fixed = $derived(finding.state === 'fixed');
	const kept = $derived(finding.state === 'kept');
	const outdated = $derived(finding.outdated);
	const live = $derived(finding.state === 'open' && !outdated);
	const expanded = $derived(open && live);

	/** The card's forms: the result is noted (a refusal shows on the card) and the page is re-read. */
	const submit: SubmitFunction = () => async ({ result, update }) => {
		onresult?.(result);
		await update({ reset: false });
	};

	/**
	 * A click anywhere on a collapsed card opens it; clicks on its own controls are theirs.
	 * @param e the click
	 */
	function onCardClick(e: MouseEvent): void {
		if (!live || open || (e.target as Element).closest('button, a, summary, form')) return;
		onopen?.();
	}
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions (Show fix is the keyboard path) -->
<article
	class="finding-card cat-{finding.category}"
	data-finding-card={finding.id}
	data-state={finding.state}
	data-open={expanded ? '' : undefined}
	data-outdated={outdated ? '' : undefined}
	data-confidence={finding.confidence}
	inert={disabled || undefined}
	onclick={onCardClick}
>
	<header class="fc-head">
		<span class="fc-badge" aria-label="Finding {finding.n}">{finding.n}</span>
		<span class="fc-cat">{LABEL[finding.category]}</span>
		{#if finding.confidence === 'possible' && !fixed}<span class="fc-possible" title="The editor was not sure about this one">possible</span>{/if}
		{#if fixed}<span class="fc-done" title="Fixed">✓ resolved</span>{/if}
	</header>
	<h3 class="fc-title">{finding.title}</h3>
	{#if !fixed && finding.explanation}<p class="fc-text">{finding.explanation}</p>{/if}
	{#if showQuote && !fixed}<blockquote class="fc-quote story-text">{finding.quote}</blockquote>{/if}
	{#if outdated}<p class="fc-outdated">text changed, check again</p>{/if}

	{#if expanded}
		{#if finding.patch !== null}
			<div class="fc-diff story-text">
				<div class="fc-label">Editor's patch</div>
				<del>{finding.quote}</del>
				<ins>{finding.patch}</ins>
			</div>
		{:else}
			<p class="fc-nopatch">The editor gave no wording for this one.</p>
		{/if}
	{/if}

	{#if !fixed}
		<div class="fc-actions">
			<!-- a quote that is not in the text cannot be patched (the server refuses): no Apply patch -->
			{#if expanded && finding.patch !== null && finding.located}
				<form method="post" action="?/applyPatch" use:enhance={submit} class="contents">
					<input type="hidden" name="finding" value={finding.id} />
					<ActionButton label="Apply patch" busyLabel="Applying…" size="sm" />
				</form>
			{/if}
			{#if expanded && onrewrite}
				<Button variant="outline" size="sm" onclick={() => onrewrite?.()}>Rewrite with writer</Button>
			{/if}
			{#if live && !open}
				<Button variant="ghost" size="sm" onclick={() => onopen?.()}>Show fix</Button>
			{/if}
			<form method="post" action="?/keep" use:enhance={submit} class="contents">
				<input type="hidden" name="finding" value={finding.id} />
				<input type="hidden" name="kept" value={kept ? '0' : '1'} />
				{#if kept}
					<ActionButton label="Report again" busyLabel="Reopening…" variant="ghost" size="sm" />
				{:else}
					<ActionButton label="Keep as is" busyLabel="Keeping…" variant="ghost" size="sm" />
				{/if}
			</form>
		</div>
	{/if}
	<ErrorSlot error={refusal?.error} link={refusal?.link} />
</article>

<style>
	.finding-card {
		--cat-tint: color-mix(in srgb, var(--cat-color) 14%, transparent);
		padding: 0.7rem 0.85rem 0.6rem;
		border: 1px solid var(--border);
		border-radius: calc(var(--radius) - 2px);
		background: var(--card);
		font-size: 0.875rem;
		line-height: 1.45;
		cursor: pointer;
		transition:
			border-color 0.15s ease,
			box-shadow 0.15s ease,
			opacity 0.2s ease;
	}
	.finding-card:hover {
		border-color: color-mix(in srgb, var(--cat-color) 45%, var(--border));
	}
	.finding-card[data-open] {
		border-color: var(--cat-color);
		box-shadow: 0 0 0 3px var(--cat-tint);
		cursor: default;
	}
	.finding-card[data-state='fixed'],
	.finding-card[data-state='kept'],
	.finding-card[data-outdated] {
		cursor: default;
	}
	.finding-card[data-outdated] {
		opacity: 0.62;
		border-style: dashed;
	}
	.finding-card[data-state='fixed'] {
		padding-block: 0.5rem;
		background: transparent;
	}
	.finding-card[data-outdated] .fc-badge,
	.finding-card[data-state='fixed'] .fc-badge {
		background: var(--muted-foreground);
	}
	.finding-card[inert] {
		opacity: 0.45;
	}
	.fc-head {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin-bottom: 0.2rem;
	}
	.fc-badge {
		display: inline-grid;
		flex: none;
		place-items: center;
		min-width: 1.25rem;
		height: 1.25rem;
		padding: 0 0.3rem;
		border-radius: 999px;
		background: var(--cat-color);
		color: var(--cat-on);
		font-size: 0.7rem;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.fc-cat {
		color: var(--cat-color);
		font-size: 0.68rem;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}
	.finding-card[data-outdated] .fc-cat,
	.finding-card[data-state='fixed'] .fc-cat {
		color: var(--muted-foreground);
	}
	.finding-card[data-confidence='possible'][data-state='open']:not([data-open]) {
		border-style: dotted;
		background: transparent;
	}
	.fc-possible {
		padding: 0 0.4rem;
		border: 1px dotted var(--muted-foreground);
		border-radius: 999px;
		color: var(--muted-foreground);
		font-size: 0.68rem;
		font-style: italic;
	}
	.fc-done {
		margin-left: auto;
		color: var(--save-saved);
		font-size: 0.75rem;
		font-weight: 600;
	}
	.fc-title {
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	.finding-card[data-state='fixed'] .fc-title {
		color: var(--muted-foreground);
		font-weight: 500;
	}
	.fc-text {
		margin-top: 0.15rem;
		color: color-mix(in srgb, var(--foreground) 82%, var(--muted-foreground));
		overflow-wrap: anywhere;
	}
	.fc-quote {
		margin: 0.45rem 0 0;
		padding-left: 0.6rem;
		border-left: 2px solid var(--border);
		color: var(--muted-foreground);
		font-size: 0.85rem;
		font-style: italic;
		overflow-wrap: anywhere;
	}
	.fc-outdated {
		margin-top: 0.35rem;
		color: var(--muted-foreground);
		font-size: 0.75rem;
		font-style: italic;
	}
	.fc-diff {
		margin-top: 0.6rem;
		padding: 0.55rem 0.7rem;
		border-radius: calc(var(--radius) - 4px);
		background: var(--background);
		font-size: 0.95rem;
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	.fc-label {
		margin-bottom: 0.2rem;
		color: var(--muted-foreground);
		font-family: var(--font-ui);
		font-size: 0.65rem;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}
	.fc-diff del {
		background: var(--diff-del-bg);
		color: var(--diff-del-fg);
	}
	.fc-diff ins {
		background: var(--diff-ins-bg);
		color: var(--diff-ins-fg);
		text-decoration: none;
	}
	.fc-nopatch {
		margin-top: 0.45rem;
		color: var(--muted-foreground);
		font-size: 0.8rem;
	}
	.fc-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem;
		margin: 0.5rem 0 0 -0.4rem;
	}
	.finding-card :global(.error-slot) {
		margin-top: 0.35rem;
		font-size: 0.8rem;
	}
</style>
