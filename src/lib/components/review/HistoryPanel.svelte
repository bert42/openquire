<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import * as Dialog from '#lib/components/ui/dialog/index';
	import { Button } from '#lib/components/ui/button/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import Markdown from '#lib/components/Markdown.svelte';
	import { relativeTime } from '#lib/time';
	import type { ReviewState } from '#lib/server/data';
	import type { RefusalView } from '#lib/results/scopes';

	type Step = ReviewState['steps'][number];
	type Props = {
		open: boolean;
		/** Newest first; current marks the latest. */
		steps: Step[];
		/** The step being viewed, its text rendered (from the page load's ?step). */
		view: { id: number; html: string } | null;
		/** View (an id) or hide (null) a step's text. */
		onview: (id: number | null) => void;
		/** The refusal of the last Go back. */
		refusal?: RefusalView | null;
		submit: SubmitFunction;
	};

	/**
	 * The draft's history in a dialog: every step newest first with its label and how long ago, View (its text,
	 * rendered under it) and Go back to this (confirmed first; going back adds a step, so nothing is lost). The current
	 * step is marked and offers no Go back.
	 */
	let { open = $bindable(false), steps, view, onview, refusal = null, submit }: Props = $props();

	/**
	 * What a step is called in the list.
	 * @param s the step
	 */
	function label(s: Step): string {
		switch (s.kind) {
			case 'generated':
				return 'Generated';
			case 'seeded':
				return 'Chapter text';
			case 'edit':
				return 'Your edit';
			case 'patch':
				return `Editor's patch: ${s.note}`;
			case 'rewrite':
				return `Writer rewrite: ${s.note}`;
			case 'back':
				return 'Went back';
		}
	}

	const CONFIRM = 'Go back to this version? Your current text stays in the history.';

	/**
	 * Clicks in the confirm dialog (Go back asks there) are not clicks outside this one.
	 * @param e the interaction
	 */
	function keepOpenForConfirm(e: Event): void {
		if ((e.target as Element | null)?.closest?.('#confirm-dialog')) e.preventDefault();
	}
</script>

<Dialog.Root bind:open onOpenChange={(o) => !o && onview(null)}>
	<Dialog.Content id="history-dialog" class="history sm:max-w-xl" onInteractOutside={keepOpenForConfirm}>
		<Dialog.Header>
			<Dialog.Title>History</Dialog.Title>
			<Dialog.Description>Every change to this draft's text, newest first. Going back adds a step; nothing is lost.</Dialog.Description>
		</Dialog.Header>
		<ol class="steps">
			{#each steps as s (s.id)}
				<li class="step" data-step={s.id} data-current={s.current ? '' : undefined}>
					<div class="step-row">
						<span class="step-dot" aria-hidden="true"></span>
						<div class="step-what">
							<span class="step-label" title={label(s)}>{label(s)}</span>
							<span class="step-time">{relativeTime(s.createdAt)}{#if s.current}{' · '}<span class="step-now">current</span>{/if}</span>
						</div>
						<div class="step-actions">
							<Button variant="ghost" size="xs" aria-expanded={view?.id === s.id} onclick={() => onview(view?.id === s.id ? null : s.id)}>{view?.id === s.id ? 'Hide' : 'View'}</Button>
							{#if !s.current}
								<form method="post" action="?/back" use:enhance={submit} class="contents">
									<input type="hidden" name="step" value={s.id} />
									<ActionButton label="Go back to this" busyLabel="Going back…" variant="outline" size="xs" confirm={CONFIRM} confirmLabel="Go back" />
								</form>
							{/if}
						</div>
					</div>
					{#if view?.id === s.id}
						<div class="step-view"><Markdown html={view.html} class="chapter-text" /></div>
					{/if}
				</li>
			{/each}
		</ol>
		<ErrorSlot error={refusal?.error} link={refusal?.link} />
	</Dialog.Content>
</Dialog.Root>

<style>
	.steps {
		display: flex;
		flex-direction: column;
		max-height: min(60vh, 34rem);
		margin: 0;
		padding: 0;
		overflow-y: auto;
		list-style: none;
	}
	.step {
		position: relative;
		padding: 0.15rem 0;
	}
	/* a thread down the dots */
	.step:not(:last-child)::before {
		content: '';
		position: absolute;
		top: 1.35rem;
		bottom: -0.35rem;
		left: 0.31rem;
		width: 1px;
		background: var(--border);
	}
	.step-row {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		padding: 0.35rem 0.25rem 0.35rem 0;
	}
	.step-dot {
		flex: none;
		width: 0.65rem;
		height: 0.65rem;
		border: 2px solid var(--muted-foreground);
		border-radius: 999px;
		background: var(--popover);
	}
	.step[data-current] .step-dot {
		border-color: var(--brand);
		background: var(--brand);
	}
	.step-what {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
	}
	.step-label {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.step[data-current] .step-label {
		font-weight: 600;
	}
	.step-time {
		color: var(--muted-foreground);
		font-size: 0.75rem;
	}
	.step-now {
		color: var(--brand);
		font-weight: 600;
	}
	.step-actions {
		display: flex;
		flex: none;
		align-items: center;
		gap: 0.25rem;
	}
	.step-view {
		max-height: 18rem;
		margin: 0.15rem 0 0.5rem 1.25rem;
		padding: 0.6rem 0.85rem;
		overflow-y: auto;
		border: 1px solid var(--border);
		border-radius: calc(var(--radius) - 4px);
		background: var(--card);
	}
	.step-view :global(.prose) {
		max-width: none;
		font-size: 0.95rem;
		line-height: 1.6;
	}
</style>
