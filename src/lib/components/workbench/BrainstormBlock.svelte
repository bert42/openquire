<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import { invalidate } from '$app/navigation';
	import * as Card from '#lib/components/ui/card/index';
	import { Button } from '#lib/components/ui/button/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AutosaveField from '#lib/components/AutosaveField.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import Markdown from '#lib/components/Markdown.svelte';
	import Reasoning from '#lib/components/workbench/Reasoning.svelte';
	import SelectionToPad from '#lib/components/workbench/SelectionToPad.svelte';
	import SentView from '#lib/components/workbench/SentView.svelte';
	import { createFollower } from '#lib/client/follower.svelte';
	import { followTail } from '#lib/client/follow';
	import type { WorkbenchState } from '#lib/server/data';
	import { createRefusals } from '#lib/client/results.svelte';
	import type { WorkbenchScope } from '#lib/results/scopes';
	import type { GuideGate } from '#lib/client/guide-gate.svelte';

	type Props = {
		threadId: number;
		question: string;
		chapterNumber: number;
		answer: WorkbenchState['answer'];
		/** The guide box's current text, sent with Use as guide. */
		guide: string;
		/** The page's gate for a guide change in flight: Use as guide waits while another one is out. */
		gate: GuideGate;
		/** Saves the guide box now (before Use as guide, so its autosave cannot overwrite the result). */
		flushGuide?: () => Promise<boolean>;
		/** Saves the notes box now (before Ask, so its autosave cannot be missed). */
		flushNotes?: () => Promise<boolean>;
		/** Use as guide has changed the guide. */
		onguide?: () => void;
		/** Use as draft has added a draft version. */
		ondraft?: () => void;
		onsaved?: () => void;
	};

	/**
	 * The brainstorm card of the story page: the question box (autosaved) with Ask (and Stop while an answer streams),
	 * the block's error line, then the answer: streamed as plain text while it is written, then the stored answer rendered
	 * from Markdown with its thinking and actions. Not a chat: each Ask sends only the current question.
	 */
	let { threadId, question: savedQuestion, chapterNumber, answer, guide, gate, flushGuide, flushNotes, onguide, ondraft, onsaved }: Props = $props();

	const NO_ANSWER = 'Ask your co-author anything about the next chapter';

	let question = $state(untrack(() => savedQuestion));
	// The server's copy: AutosaveField keeps unsaved typing over it.
	$effect(() => {
		question = savedQuestion;
	});

	let askForm = $state<HTMLFormElement | null>(null);
	let askButton = $state<ActionButton | null>(null);
	let answerEl = $state<HTMLElement | null>(null);
	let sentView = $state<SentView | null>(null);

	const generation = $derived(answer?.generation ?? null);
	/** The answer being written; at its end the page is re-read so the stored answer shows (never the streamed buffer), then Ask flashes. */
	const stream = createFollower({
		stored: () => generation,
		refresh: () => invalidate('openquire:workbench'),
		onEnd: (status) => askButton?.showOutcome(status === 'error' ? 'fail' : 'ok'),
	});
	/** An answer is being written: streaming, being re-read after its end, or live on the server (until given up on). */
	const live = $derived(stream.live);

	/**
	 * The refusal of the block's last action (Ask, Use as guide, Use as draft, Save selection to pad), if any, shown under
	 * the question box whatever its scope; the next result clears it.
	 */
	const refusals = createRefusals<WorkbenchScope>();
	const refusal = $derived(refusals.current);

	/** ⌘/Ctrl+Enter in the question box: Ask, unless an answer is being written. */
	function askNow(): void {
		if (!live) askForm?.requestSubmit();
	}

	/** Ask: keeps the question box's text after a success (no form reset) and follows the new answer at once. */
	const askEnhance = refusals.submit({ before: async () => void (await flushNotes?.()), follow: (id) => stream.follow(id) });

	/**
	 * Use as guide: the guide box is saved first, then the answer is added to it and the guide box shows the result; the
	 * page's gate is held until then, and the post is dropped while another guide change holds it.
	 */
	const useAsGuideSubmit = refusals.submit({
		before: async () => void (await flushGuide?.()),
		reset: true,
		after: (result) => {
			if (result.type === 'success') onguide?.();
		},
	});
	const useAsGuide: SubmitFunction = (input) => gate.guard('use', useAsGuideSubmit)(input);

	/** Use as draft: the guide box is saved first (the new version notes the guide of that moment), then the draft shows it. */
	const useAsDraft = refusals.submit({
		before: async () => void (await flushGuide?.()),
		reset: true,
		after: (result) => {
			if (result.type === 'success') ondraft?.();
		},
	});
</script>

<Card.Root size="sm" id="brainstorm" data-block="brainstorm">
	<Card.Header>
		<Card.Title class="flex items-center gap-2"><span aria-hidden="true">💬</span>Brainstorm · chapter {chapterNumber}</Card.Title>
	</Card.Header>
	<Card.Content>
		<form method="post" action="?/ask" bind:this={askForm} use:enhance={askEnhance}>
			<input type="hidden" name="thread" value={threadId} />
			<AutosaveField
				url="/api/threads/{threadId}/autosave"
				field="question"
				bind:value={question}
				id="brainstorm-question"
				multiline
				story
				autogrow
				rows={3}
				placeholder="Ask your co-author… (⌘/Ctrl+Enter asks)"
				aria-label="Your question for the co-author"
				submitTarget={askNow}
				{onsaved}
			/>
			<div class="block-actions">
				{#if live}
					<!-- Stop aborts the running answer; its stream then ends and the partial answer shows. -->
					<ActionButton label="■ Stop" busyLabel="Stopping…" variant="outline" onclick={stream.stop} />
				{/if}
				<ActionButton bind:this={askButton} id="ask-btn" label="Ask" busyLabel="Thinking…" busy={live} model />
			</div>
		</form>
		<ErrorSlot error={refusal?.error} link={refusal?.link} />
		<p class="ask-hint">An answer can be sent up with "Use as guide", or with "Use as draft" when it came out as the chapter itself.</p>

		{#if live}
			<article class="answer" id="brainstorm-answer" data-streaming use:followTail={stream.content + stream.reasoning}>
				{#if stream.reasoning}<Reasoning text={stream.reasoning} tokens={null} />{/if}
				<div class="answer-text streaming story-text">{stream.content}</div>
			</article>
		{:else if answer}
			<article class="answer" id="brainstorm-answer" data-answer={answer.id} data-generation-failed={generation?.status === 'error' ? '' : undefined} bind:this={answerEl}>
				{#if answer.reasoning}<Reasoning text={answer.reasoning} tokens={answer.reasoningTokens} />{/if}
				{#if answer.content.trim() !== ''}<Markdown html={answer.html} class="answer-text" />{/if}
				{#if generation?.status === 'error' && generation.error}<p class="error" role="alert">{generation.error}</p>{/if}
				{#if stream.error}<p class="error" role="alert">{stream.error}</p>{/if}
				{#if generation?.status === 'aborted'}<p class="muted">Stopped before the answer finished.</p>{/if}
				{#if generation?.status === 'done' && answer.content.trim() === ''}
					<p class="error" role="alert" data-empty-answer>
						{#if answer.reasoning}
							The co-author used its output limit on thinking and wrote no answer. Ask again; if it happens again, raise "Max output tokens" or lower the reasoning effort in the
							writer settings.
						{:else}
							The co-author returned no text. Ask again.
						{/if}
					</p>
				{/if}
				<div class="answer-actions">
					{#if generation}
						<Button variant="ghost" size="xs" href="/generations/{generation.id}/request" onclick={(e: MouseEvent) => sentView?.open(e)}>what was sent</Button>
					{/if}
					<SelectionToPad area={answerEl} chapter={chapterNumber} onresult={refusals.note} />
					{#if answer.content.trim() !== ''}
						<form method="post" action="?/useAsGuide" use:enhance={useAsGuide} class="contents">
							<input type="hidden" name="thread" value={threadId} />
							<input type="hidden" name="guide" value={guide} />
							<ActionButton label="Use as guide" busyLabel="Copying…" variant="ghost" size="xs" disabled={gate.holder !== null} />
						</form>
						<form method="post" action="?/useAsDraft" use:enhance={useAsDraft} class="contents">
							<input type="hidden" name="thread" value={threadId} />
							<ActionButton label="Use as draft" busyLabel="Copying…" variant="ghost" size="xs" />
						</form>
					{/if}
				</div>
				{#if generation}<SentView bind:this={sentView} generationId={generation.id} />{/if}
			</article>
		{:else}
			<div class="answer answer-empty" id="brainstorm-answer"><EmptyState title={NO_ANSWER} /></div>
		{/if}
	</Card.Content>
</Card.Root>

<style>
	.ask-hint {
		margin: 0.6rem 0 0;
		color: var(--muted-foreground);
		font-size: 0.78rem;
	}
	.block-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: flex-end;
		gap: 0.5rem;
		margin-top: 0.75rem;
	}
	:global(#brainstorm .error-slot) {
		margin-top: 0.5rem;
	}
	.answer {
		margin-top: 1rem;
		padding-top: 0.75rem;
		border-top: 1px solid var(--border);
	}
	.answer-empty :global(.empty) {
		padding-block: 1.25rem;
	}
	/* Reading measure, as for the draft. */
	.answer :global(.answer-text) {
		max-width: 70ch;
		font-size: 16px;
		line-height: 1.65;
	}
	.streaming {
		min-height: 3rem;
		white-space: pre-wrap;
	}
	.answer-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.125rem;
		margin: 0.5rem 0 0 -0.5rem;
	}
	.answer :global(.answer-text > :first-child) {
		margin-top: 0;
	}
	.answer :global(.answer-text p) {
		margin: 0 0 1em;
	}
	.answer :global(.answer-text :is(h1, h2, h3, h4)) {
		margin: 1.4em 0 0.5em;
		font-weight: 600;
		line-height: 1.25;
	}
	.answer :global(.answer-text h1) {
		font-size: 1.5em;
	}
	.answer :global(.answer-text h2) {
		font-size: 1.25em;
	}
	.answer :global(.answer-text :is(h3, h4)) {
		font-size: 1.1em;
	}
	.answer :global(.answer-text :is(ul, ol)) {
		margin: 0 0 1em;
		padding-left: 1.5em;
	}
	.answer :global(.answer-text ul) {
		list-style: disc;
	}
	.answer :global(.answer-text ol) {
		list-style: decimal;
	}
	.answer :global(.answer-text blockquote) {
		margin: 0 0 1em;
		padding-left: 1em;
		border-left: 3px solid var(--border);
		color: var(--muted-foreground);
	}
	.answer :global(.answer-text hr) {
		margin: 1.5em auto;
		width: 30%;
		border: 0;
		border-top: 1px solid var(--border);
	}
</style>
