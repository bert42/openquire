<script lang="ts">
	import { tick } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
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
	import { createFollower } from '#lib/client/follower.svelte';
	import { followTail } from '#lib/client/follow';
	import type { CastMember, WorkbenchState } from '#lib/server/data';
	import { createRefusals } from '#lib/client/results.svelte';
	import type { WorkbenchScope } from '#lib/results/scopes';
	import type { GuideGate } from '#lib/client/guide-gate.svelte';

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
		/** The page's gate for a guide change in flight: Generate and Regenerate wait while another one is out. */
		gate: GuideGate;
		/** Saves the notes box now (before a Generate, so its autosave cannot be missed). */
		flushNotes?: () => Promise<boolean>;
		onsaved?: () => void;
	};

	/**
	 * The guide and draft cards of the story page: the guide box (autosaved) with Generate (and Stop while a draft is
	 * written), the guide's error line, then the selected draft: streamed as plain text while it is written, then the
	 * stored version as a DraftCard, or an empty state; the draft's error line under it.
	 */
	let { storyId, threadId, chapterNumber, guide = $bindable(''), savedGuide, draft, pov, members, gate, flushNotes, onsaved }: Props = $props();

	let generateForm = $state<HTMLFormElement | null>(null);
	let generateButton = $state<ActionButton | null>(null);
	let guideField = $state<AutosaveField | null>(null);

	const generation = $derived(draft?.generation ?? null);
	/** The draft being written; at its end the page is re-read so the stored draft shows (never the streamed buffer), then Generate flashes. */
	const stream = createFollower({
		stored: () => generation,
		refresh: () => invalidate('openquire:workbench'),
		onEnd: (status) => generateButton?.showOutcome(status === 'error' ? 'fail' : 'ok'),
	});
	/** A draft is being written: streaming, being re-read after its end, or live on the server (until given up on). */
	const live = $derived(stream.live);

	/** The refusal of the blocks' last action, shown under the guide or under the draft by its scope. */
	const refusals = createRefusals<WorkbenchScope>();
	const guideRefusal = $derived(refusals.for('guide'));
	const draftRefusal = $derived(refusals.for('draft'));

	/** Saves the guide box now; resolves true once the server holds its text. */
	export function flushGuide(): Promise<boolean> {
		return guideField?.flush() ?? Promise.resolve(true);
	}

	/**
	 * The guide box is read-only while something else changes the saved guide (an add from the Ideas tab), so it never
	 * holds typing newer than that change (its next save would write the change away).
	 */
	let locked = $state(false);

	/**
	 * Makes the guide box read-only, then saves what is typed in it. Resolves true once the server holds its text; on a
	 * failed save (or one that throws) the box is unlocked again and it resolves false.
	 */
	export async function lock(): Promise<boolean> {
		locked = true;
		let saved = false;
		try {
			await tick();
			saved = await flushGuide();
		} catch {
			saved = false;
		}
		if (!saved) locked = false;
		return saved;
	}

	/** Lets the guide box be typed in again (once the page has been re-read after the change). */
	export function unlock(): void {
		locked = false;
	}

	/** Another guide change is out (an add from the Ideas tab, a Use in guide): Generate would post the old guide. */
	const waiting = $derived(gate.holder !== null);

	/** ⌘/Ctrl+Enter in the guide box: Generate, unless a draft is being written or another guide change is out. */
	function generateNow(): void {
		if (!live && !waiting) generateForm?.requestSubmit();
	}

	/**
	 * Generate and Regenerate: keep the guide box's text (no form reset) and follow the new draft at once; the page's gate
	 * is held until the result is applied, and the post is dropped while another guide change holds it.
	 */
	const generateSubmit = refusals.submit({ before: async () => void (await flushNotes?.()), follow: (id) => stream.follow(id) });
	const generateEnhance: SubmitFunction = (input) => gate.guard('generate', generateSubmit)(input);
</script>

<section id="guide-draft" class="guide-draft">
	<Card.Root size="sm" data-block="guide" data-guide="generate">
		<Card.Header>
			<div class="guide-head">
				<Card.Title>Guide · chapter {chapterNumber}</Card.Title>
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
					readonly={locked}
					submitTarget={generateNow}
					{onsaved}
				/>
				<div class="block-actions">
					{#if live}
						<!-- Stop aborts the running draft; its stream then ends and the partial draft shows. -->
						<ActionButton label="■ Stop" busyLabel="Stopping…" variant="outline" onclick={stream.stop} />
					{/if}
					<ActionButton bind:this={generateButton} id="generate-btn" label="Generate" busyLabel="Generating…" busy={live} disabled={waiting} model />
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
						<h2 class="card-title">Draft</h2>
						{#if draft}<Badge variant="secondary" data-version>v{draft.version}</Badge>{/if}
						<span class="muted">writing…</span>
					</header>
					{#if stream.reasoning}<Reasoning text={stream.reasoning} tokens={null} />{/if}
					<div class="streaming draft-prose story-text">{stream.content}</div>
				</article>
			{:else if draft}
				{#key draft.id}
					<DraftCard {storyId} {draft} {threadId} {guide} {savedGuide} regenerate={generateEnhance} {waiting} onresult={refusals.note} {onsaved} />
				{/key}
			{:else}
				<EmptyState title="Write a guide, then Generate" hint="Or use the brainstorming box below to get inspiration." />
			{/if}
			{#if stream.error}<p class="error" role="alert">{stream.error}</p>{/if}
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
