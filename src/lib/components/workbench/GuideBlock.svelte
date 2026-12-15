<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { enhance, type ActionResult, type SubmitFunction } from '$app/forms';
	import { invalidate } from '$app/navigation';
	import * as Card from '#lib/components/ui/card/index';
	import { Badge } from '#lib/components/ui/badge/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AutosaveField from '#lib/components/AutosaveField.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import DraftCard from '#lib/components/workbench/DraftCard.svelte';
	import PovControl from '#lib/components/workbench/PovControl.svelte';
	import Reasoning from '#lib/components/workbench/Reasoning.svelte';
	import { createGenerationStream, type EndStatus } from '#lib/client/stream.svelte';
	import { followTail } from '#lib/client/follow';
	import type { CastMember, WorkbenchState } from '#lib/server/data';

	type Props = {
		storyId: number;
		threadId: number;
		chapterNumber: number;
		/** The guide box's text (bound: Use as guide in the brainstorm block changes it). */
		guide: string;
		/** The guide as saved, to tell whether it changed since a draft version was written. */
		savedGuide: string;
		draft: WorkbenchState['draft'];
		/** The chapter's point of view and the cast the control offers (not shown without a cast). */
		pov: WorkbenchState['thread']['pov'];
		members: Pick<CastMember, 'characterId' | 'name'>[];
		/** Saves the notes box now (before a Generate, so its autosave cannot be missed). */
		flushNotes?: () => Promise<boolean>;
		onsaved?: () => void;
	};

	/**
	 * The guide and draft cards of the story page: the guide box (autosaved) with Generate (and Stop while a draft is
	 * written), the guide's error line, then the selected draft: streamed as plain text while it is written, then the
	 * stored version as a DraftCard, or an empty state; the draft's error line under it.
	 */
	let { storyId, threadId, chapterNumber, guide = $bindable(''), savedGuide, draft, pov, members, flushNotes, onsaved }: Props = $props();

	const stream = createGenerationStream();
	/** The generation being followed (or last followed): each one is attached once. */
	let followedId = $state<number | null>(null);
	/** The stream has ended and the page data is being re-read. */
	let refreshing = $state(false);
	let generateForm = $state<HTMLFormElement | null>(null);
	let generateButton = $state<ActionButton | null>(null);
	let guideField = $state<AutosaveField | null>(null);

	const generation = $derived(draft?.generation ?? null);
	const storedLive = $derived(generation?.live === true);
	/** A draft is being written: streaming, being re-read after its end, or live on the server (until followed). */
	const live = $derived(stream.live || refreshing || (storedLive && stream.error === null));
	const liveId = $derived(followedId ?? (storedLive ? generation!.id : null));

	type Refusal = { error?: string; link?: { href: string; label: string }; scope?: 'guide' | 'draft' };
	/**
	 * The refusal of the blocks' last action, shown under the guide or under the draft by its scope. Kept here rather
	 * than read from page.form, which an invalidation running at the same time (an autosave's) clears.
	 */
	let refusal = $state<Refusal | null>(null);
	const guideRefusal = $derived(refusal?.scope === 'guide' ? refusal : null);
	const draftRefusal = $derived(refusal?.scope === 'draft' ? refusal : null);

	/**
	 * Notes the result of one of the blocks' actions: a refusal shows under its block, anything else clears it.
	 * @param result the action's result
	 */
	function noteResult(result: ActionResult): void {
		refusal = result.type === 'failure' ? ((result.data ?? {}) as Refusal) : null;
	}

	/** Saves the guide box now; resolves true once the server holds its text. */
	export function flushGuide(): Promise<boolean> {
		return guideField?.flush() ?? Promise.resolve(true);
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
	 * The stream ended: re-read the page so the stored draft shows (never the streamed buffer), then flash Generate.
	 * @param status how the generation ended
	 */
	async function ended(status: EndStatus): Promise<void> {
		refreshing = true;
		try {
			await invalidate('openquire:workbench');
		} finally {
			refreshing = false;
		}
		generateButton?.showOutcome(status === 'error' ? 'fail' : 'ok');
	}

	// A draft still being written when the page loads (a reload, or coming back to the page): follow it at once.
	$effect(() => {
		if (generation?.live) {
			const id = generation.id;
			untrack(() => follow(id));
		}
	});

	onDestroy(() => stream.detach());

	/** ⌘/Ctrl+Enter in the guide box: Generate, unless a draft is being written. */
	function generateNow(): void {
		if (!live) generateForm?.requestSubmit();
	}

	/** Stop: aborts the running draft; its stream then ends and the partial draft shows. */
	async function stop(): Promise<'fail' | void> {
		if (liveId === null) return;
		const res = await fetch(`/api/generations/${liveId}/abort`, { method: 'POST' }).catch(() => null);
		return res?.ok ? undefined : 'fail';
	}

	/** Generate and Regenerate: keep the guide box's text (no form reset) and follow the new draft at once. */
	const generateEnhance: SubmitFunction = async () => {
		await flushNotes?.();
		return async ({ result, update }) => {
			noteResult(result);
			const id = result.type === 'success' ? result.data?.generationId : undefined;
			if (typeof id === 'number') follow(id);
			await update({ reset: false });
		};
	};
</script>

<section id="guide-draft" class="guide-draft" data-guide="generate">
	<Card.Root size="sm" data-block="guide">
		<Card.Header>
			<div class="guide-head">
				<Card.Title class="flex items-center gap-2"><span aria-hidden="true">✍️</span>Guide · chapter {chapterNumber}</Card.Title>
				{#if members.length > 0}<PovControl {threadId} {pov} {members} />{/if}
			</div>
		</Card.Header>
		<Card.Content>
			<form method="post" action="?/generate" bind:this={generateForm} use:enhance={generateEnhance}>
				<input type="hidden" name="thread" value={threadId} />
				<AutosaveField
					bind:this={guideField}
					url="/api/threads/{threadId}/autosave"
					field="guide"
					bind:value={guide}
					id="guide"
					multiline
					story
					autogrow
					rows={4}
					placeholder="What should this chapter do? (⌘/Ctrl+Enter generates)"
					aria-label="Guide: what should this chapter do?"
					submitTarget={generateNow}
					{onsaved}
				/>
				<div class="block-actions">
					{#if live && liveId !== null}
						<ActionButton label="■ Stop" busyLabel="Stopping…" variant="outline" onclick={stop} />
					{/if}
					<ActionButton bind:this={generateButton} id="generate-btn" label="Generate" busyLabel="Generating…" busy={live} model />
				</div>
			</form>
			<ErrorSlot error={guideRefusal?.error} link={guideRefusal?.link} />
		</Card.Content>
	</Card.Root>
	<Card.Root size="sm" data-block="draft" id="draft-block" data-guide="edit save">
		<Card.Content>
			{#if live}
				<article class="draft-card" id="draft-card" data-streaming use:followTail={stream.content + stream.reasoning}>
					<header class="draft-head">
						<h2 class="card-title"><span aria-hidden="true">📄</span> Draft</h2>
						{#if draft}<Badge variant="secondary" data-version>v{draft.version}</Badge>{/if}
						<span class="muted">writing…</span>
					</header>
					{#if stream.reasoning}<Reasoning text={stream.reasoning} tokens={null} />{/if}
					<div class="streaming draft-prose story-text">{stream.content}</div>
				</article>
			{:else if draft}
				{#key draft.id}
					<DraftCard {storyId} {draft} {threadId} {guide} {savedGuide} regenerate={generateEnhance} onresult={noteResult} {onsaved} />
				{/key}
			{:else}
				<EmptyState title="Write a guide, then Generate" hint="Or use the brainstorming box below to get inspiration." />
			{/if}
			{#if storedLive && stream.error}<p class="error" role="alert">{stream.error}</p>{/if}
			<ErrorSlot error={draftRefusal?.error} link={draftRefusal?.link} />
		</Card.Content>
	</Card.Root>
</section>

<style>
	.guide-draft {
		display: flex;
		flex-direction: column;
		gap: 1rem;
	}
	.guide-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem 1rem;
	}
	.block-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: flex-end;
		gap: 0.5rem;
		margin-top: 0.75rem;
	}
	.guide-draft :global(.error-slot) {
		margin-top: 0.5rem;
	}
	.guide-draft :global(.draft-head) {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		margin-bottom: 0.5rem;
	}
	.guide-draft :global(.card-title) {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		font-family: var(--font-ui);
		font-size: 0.8125rem;
		font-weight: 600;
	}
	/* Reading comfort: serif at 17px, 1.65 line height, about 70 characters a line. */
	.guide-draft :global(.draft-prose) {
		max-width: 70ch;
		font-family: var(--font-story);
		font-size: 17px;
		line-height: 1.65;
	}
	.streaming {
		min-height: 6rem;
		white-space: pre-wrap;
	}
</style>
