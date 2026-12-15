<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { enhance, type ActionResult, type SubmitFunction } from '$app/forms';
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
	import { createGenerationStream, type EndStatus } from '#lib/client/stream.svelte';
	import { followTail } from '#lib/client/follow';
	import type { WorkbenchState } from '#lib/server/data';

	type Props = {
		threadId: number;
		question: string;
		chapterNumber: number;
		answer: WorkbenchState['answer'];
		/** The guide box's current text, sent with Use as guide. */
		guide: string;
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
	let { threadId, question: savedQuestion, chapterNumber, answer, guide, flushGuide, flushNotes, onguide, ondraft, onsaved }: Props = $props();

	const NO_ANSWER = 'Ask your co-author anything about the next chapter';

	let question = $state(untrack(() => savedQuestion));
	// The server's copy: AutosaveField keeps unsaved typing over it.
	$effect(() => {
		question = savedQuestion;
	});

	const stream = createGenerationStream();
	/** The generation being followed (or last followed): each one is attached once. */
	let followedId = $state<number | null>(null);
	/** The stream has ended and the page data is being re-read. */
	let refreshing = $state(false);
	let askForm = $state<HTMLFormElement | null>(null);
	let askButton = $state<ActionButton | null>(null);
	let answerEl = $state<HTMLElement | null>(null);
	let sentView = $state<SentView | null>(null);

	const generation = $derived(answer?.generation ?? null);
	const storedLive = $derived(generation?.live === true);
	/** An answer is being written: streaming, being re-read after its end, or live on the server (until followed). */
	const live = $derived(stream.live || refreshing || (storedLive && stream.error === null));
	const liveId = $derived(followedId ?? (storedLive ? generation!.id : null));

	type Refusal = { error?: string; link?: { href: string; label: string } };
	/**
	 * The refusal of the block's last action (Ask, Use as guide, Use as draft, Save selection to pad), if any. Kept here rather than
	 * read from page.form, which an invalidation running at the same time (an autosave's) clears.
	 */
	let refusal = $state<Refusal | null>(null);

	/**
	 * Notes the result of one of the block's actions: a refusal shows under the question box, anything else clears it.
	 * @param result the action's result
	 */
	function noteResult(result: ActionResult): void {
		refusal = result.type === 'failure' ? ((result.data ?? {}) as Refusal) : null;
	}

	/**
	 * Follows a generation's stream, once per generation.
	 * @param id the generation
	 */
	function follow(id: number): void {
		if (id === followedId) return;
		followedId = id;
		stream.attach(id, (status) => void ended(status));
	}

	/**
	 * The stream ended: re-read the page so the stored answer shows (never the streamed buffer), then flash Ask.
	 * @param status how the generation ended
	 */
	async function ended(status: EndStatus): Promise<void> {
		refreshing = true;
		try {
			await invalidate('openquire:workbench');
		} finally {
			refreshing = false;
		}
		askButton?.showOutcome(status === 'error' ? 'fail' : 'ok');
	}

	// An answer still being written when the page loads (a reload, or coming back to the page): follow it at once.
	$effect(() => {
		if (generation?.live) {
			const id = generation.id;
			untrack(() => follow(id));
		}
	});

	onDestroy(() => stream.detach());

	/** ⌘/Ctrl+Enter in the question box: Ask, unless an answer is being written. */
	function askNow(): void {
		if (!live) askForm?.requestSubmit();
	}

	/** Stop: aborts the running answer; its stream then ends and the partial answer shows. */
	async function stop(): Promise<'fail' | void> {
		if (liveId === null) return;
		const res = await fetch(`/api/generations/${liveId}/abort`, { method: 'POST' }).catch(() => null);
		return res?.ok ? undefined : 'fail';
	}

	/** Ask: keeps the question box's text after a success (no form reset) and follows the new answer at once. */
	const askEnhance: SubmitFunction = async () => {
		await flushNotes?.();
		return async ({ result, update }) => {
			noteResult(result);
			const id = result.type === 'success' ? result.data?.generationId : undefined;
			if (typeof id === 'number') follow(id);
			await update({ reset: false });
		};
	};

	/** Use as guide: the guide box is saved first, then the answer is added to it and the guide box shows the result. */
	const useAsGuide: SubmitFunction = async () => {
		await flushGuide?.();
		return async ({ update, result }) => {
			noteResult(result);
			await update();
			if (result.type === 'success') onguide?.();
		};
	};

	/** Use as draft: the guide box is saved first (the new version notes the guide of that moment), then the draft shows it. */
	const useAsDraft: SubmitFunction = async () => {
		await flushGuide?.();
		return async ({ update, result }) => {
			noteResult(result);
			await update();
			if (result.type === 'success') ondraft?.();
		};
	};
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
				{#if live && liveId !== null}
					<ActionButton label="■ Stop" busyLabel="Stopping…" variant="outline" onclick={stop} />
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
				{#if storedLive && stream.error}<p class="error" role="alert">{stream.error}</p>{/if}
				{#if generation?.status === 'aborted'}<p class="muted">Stopped before the answer finished.</p>{/if}
				<div class="answer-actions">
					{#if generation}
						<Button variant="ghost" size="xs" href="/generations/{generation.id}/request" onclick={(e: MouseEvent) => sentView?.open(e)}>what was sent</Button>
					{/if}
					<SelectionToPad area={answerEl} chapter={chapterNumber} onresult={noteResult} />
					{#if answer.content.trim() !== ''}
						<form method="post" action="?/useAsGuide" use:enhance={useAsGuide} class="contents">
							<input type="hidden" name="thread" value={threadId} />
							<input type="hidden" name="guide" value={guide} />
							<ActionButton label="Use as guide" busyLabel="Copying…" variant="ghost" size="xs" />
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
