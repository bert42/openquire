<script lang="ts">
	import type { Snippet } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import MeterBar from '#lib/components/MeterBar.svelte';
	import ModelActivity from '#lib/components/ModelActivity.svelte';
	import { Button } from '#lib/components/ui/button/index';
	import type { RefusalView } from '#lib/results/scopes';

	type Props = {
		backHref: string;
		backLabel: string;
		title: string;
		storyTitle: string;
		/** The status pill: its text, its tone, and an optional note after it (the text changed since the check). */
		status: { text: string; tone: 'idle' | 'busy' | 'ok' | 'open' };
		staleNote?: string | null;
		meter: { estimate: number; limit: number | null; level: 'ok' | 'warn' | 'over' | 'none' };
		/** Check or Check again. */
		checkLabel: string;
		/** A check is running: Check is busy and Stop is offered. */
		live: boolean;
		/** Check is off for now (a paragraph is in the edit box). */
		checkDisabled?: boolean;
		/** The request of the latest check ("what was sent"), when there is one. */
		sentHref?: string | null;
		canStop: boolean;
		stop: () => Promise<'fail' | void>;
		checkEnhance: SubmitFunction;
		/** The refusal of the bar's last action (Check), with its link. */
		refusal?: RefusalView | null;
		/** How the last check ended, when that needs saying (its error, a lost stream, stopped). */
		message?: { text: string; tone: 'error' | 'muted' } | null;
		/** A quiet note under the bar (the chapter changed since the rework started). */
		note?: string | null;
		/** The review is closed (accepted or saved): no status, meter or Check, only where it is and the way back. */
		closed?: boolean;
		/** The right-hand slot: History and the actions that end the review (Accept, or Save and Discard of a rework). */
		actions?: Snippet;
	};

	/**
	 * The review screen's sticky bar: back link, what is being reviewed, the status pill, the editor's context meter,
	 * a quiet "what was sent" link to the latest check's request, Check / Check again (busy while the editor reads, with
 * Stop; off while a paragraph is in the edit box), and a slot on the right; the bar's refusal, how the
	 * last check ended and a quiet note show under it. The model activity shows after the title, always. A closed
	 * review's bar keeps only the back link, the title and the model activity.
	 */
	let { backHref, backLabel, title, storyTitle, status, staleNote = null, meter, checkLabel, live, checkDisabled = false, sentHref = null, canStop, stop, checkEnhance, refusal = null, message = null, note = null, closed = false, actions }: Props = $props();

	let checkButton = $state<ActionButton | null>(null);
	let checkForm = $state<HTMLFormElement | null>(null);

	/** Presses Check as a click would (nothing when it is off or busy): the page's check enhance handles the result. */
	export function check(): void {
		const button = checkForm?.querySelector<HTMLButtonElement>('#check-btn');
		if (button && !button.disabled) checkForm?.requestSubmit(button);
	}

	/**
	 * Flashes the outcome of a check on the Check button once it has ended.
	 * @param outcome how it ended
	 */
	export function showOutcome(outcome: 'ok' | 'fail'): void {
		checkButton?.showOutcome(outcome);
	}
</script>

<header class="review-bar" id="review-bar">
	<div class="bar-row">
		<div class="bar-where">
			<Button variant="ghost" size="sm" href={backHref} class="bar-back">← {backLabel}</Button>
			<div class="bar-title">
				<h1>{title}</h1>
				<span class="bar-story">{storyTitle}</span>
			</div>
		</div>
		<ModelActivity />
		{#if !closed}
			<div class="bar-status">
				<span class="pills" data-status aria-live="polite">
					<span class="pill" data-tone={status.tone}>{status.text}</span>
					{#if staleNote}<span class="pill" data-tone="stale">{staleNote}</span>{/if}
				</span>
				{#if sentHref}<a class="bar-sent" href={sentHref}>what was sent</a>{/if}
				<span class="bar-meter" title="What the editor reads"><MeterBar {...meter} /></span>
			</div>
			<div class="bar-actions">
				<form bind:this={checkForm} method="post" action="?/check" use:enhance={checkEnhance} class="contents">
					{#if live && canStop}
						<ActionButton label="■ Stop" busyLabel="Stopping…" variant="outline" size="sm" onclick={stop} />
					{/if}
					<!-- a started check does not flash: its end does (showOutcome), and a Stop not at all -->
					<ActionButton
						bind:this={checkButton}
						id="check-btn"
						label={checkLabel}
						busyLabel="Reading…"
						model
						busy={live}
						disabled={checkDisabled}
						size="sm"
						quiet={(form) => (form as { ok?: unknown } | null)?.ok === true}
					/>
				</form>
				<div class="bar-slot" data-slot="actions">{@render actions?.()}</div>
			</div>
		{/if}
	</div>
	{#if refusal?.error || message || note}
		<div class="bar-messages">
			<ErrorSlot error={refusal?.error} link={refusal?.link} />
			{#if message}<p class={message.tone === 'error' ? 'error' : 'muted'} role={message.tone === 'error' ? 'alert' : undefined}>{message.text}</p>{/if}
			{#if note}<p class="muted" id="chapter-changed">{note}</p>{/if}
		</div>
	{/if}
</header>

<style>
	.review-bar {
		position: sticky;
		top: 0;
		z-index: 30;
		border-bottom: 1px solid var(--border);
		background: color-mix(in srgb, var(--card) 88%, transparent);
		backdrop-filter: blur(10px);
	}
	.bar-row,
	.bar-messages {
		max-width: var(--review-max, 1440px);
		margin: 0 auto;
		padding: 0.55rem 1.5rem;
	}
	.bar-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.75rem 1.25rem;
	}
	.bar-where {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-width: 0;
		margin-right: auto;
	}
	.bar-where :global(.bar-back) {
		color: var(--muted-foreground);
	}
	.bar-title {
		display: flex;
		flex-direction: column;
		min-width: 0;
		padding-left: 0.75rem;
		border-left: 1px solid var(--border);
	}
	.bar-title h1 {
		font-family: var(--font-story);
		font-size: 1.05rem;
		font-weight: 600;
		line-height: 1.25;
	}
	.bar-story {
		overflow: hidden;
		color: var(--muted-foreground);
		font-size: 0.72rem;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.bar-status {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}
	.pills {
		display: inline-flex;
		flex-wrap: wrap;
		gap: 0.4rem;
	}
	.bar-sent {
		color: var(--muted-foreground);
		font-size: 0.72rem;
		text-decoration: underline;
	}
	.bar-meter {
		display: inline-flex;
		margin-left: 0.25rem;
	}
	.pill {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		height: 1.6rem;
		padding: 0 0.7rem;
		border: 1px solid transparent;
		border-radius: 999px;
		background: var(--muted);
		color: var(--foreground);
		font-size: 0.75rem;
		white-space: nowrap;
	}
	.pill[data-tone='idle'] {
		color: var(--muted-foreground);
	}
	.pill[data-tone='ok']::before,
	.pill[data-tone='open']::before,
	.pill[data-tone='busy']::before {
		content: '';
		width: 0.45rem;
		height: 0.45rem;
		border-radius: 999px;
		background: var(--save-saved);
	}
	.pill[data-tone='open']::before {
		background: var(--brand);
	}
	.pill[data-tone='busy']::before {
		background: var(--brand);
		animation: review-pulse 1.4s ease-in-out infinite;
	}
	.pill[data-tone='stale'] {
		border-color: color-mix(in srgb, var(--save-pending) 55%, transparent);
		background: color-mix(in srgb, var(--save-pending) 12%, transparent);
	}
	.bar-actions {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}
	.bar-slot:empty {
		display: none;
	}
	.bar-messages {
		padding-top: 0;
		text-align: right;
	}
	.bar-messages p {
		margin: 0;
	}
	@keyframes review-pulse {
		50% {
			opacity: 0.3;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.pill[data-tone='busy']::before {
			animation: none;
		}
	}
</style>
