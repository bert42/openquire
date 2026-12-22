<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { enhance, type ActionResult, type SubmitFunction } from '$app/forms';
	import { goto, invalidate } from '$app/navigation';
	import { Badge } from '#lib/components/ui/badge/index';
	import { Button } from '#lib/components/ui/button/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AutosaveField from '#lib/components/AutosaveField.svelte';
	import Markdown from '#lib/components/Markdown.svelte';
	import Reasoning from '#lib/components/workbench/Reasoning.svelte';
	import SentView from '#lib/components/workbench/SentView.svelte';
	import { draftAcceptConfirm } from '#lib/client/confirm-texts';
	import { showNotice } from '#lib/client/results.svelte';
	import { bannedMarks } from '#lib/client/banned-marks';
	import { bannedLine, findBanned } from '#lib/text/banned';
	import type { WorkbenchState } from '#lib/server/data';

	type Props = {
		storyId: number;
		draft: NonNullable<WorkbenchState['draft']>;
		threadId: number;
		/** The guide box's current text, sent with Regenerate. */
		guide: string;
		/** The guide as saved, compared with the guide this version was written from. */
		savedGuide: string;
		/** How Regenerate's result is applied (the guide block's: it follows the new draft's stream). */
		regenerate: SubmitFunction;
		/** Another guide change is out (an add from the Ideas tab, a Use in guide): Regenerate would post the old guide. */
		waiting?: boolean;
		/** Notes the result of the card's actions (refusals show under the draft). */
		onresult: (result: ActionResult) => void;
		onsaved?: () => void;
	};

	/**
	 * One finished draft version: its version among the thread's drafts with ‹ ›, the "edited" badge, the model, the
	 * guide it was written from, its thinking and how it ended, the text rendered from Markdown with the story's banned phrases marked (or, while Edit is on,
	 * the autosaving edit box), a line naming the banned phrases found, a quiet line while the editor has not read it, and Revert to generated, what was sent,
	 * Editor check (opens the review screen and starts the check; once checked, Review · n open only opens it), Edit/Done,
	 * Regenerate and Accept as chapter (which says so when the editor has not read the draft).
	 */
	let { storyId, draft, threadId, guide, savedGuide, regenerate, waiting = false, onresult, onsaved }: Props = $props();

	/** The edit box is open (instead of the read view). */
	let editing = $state(false);
	/** Done is waiting for the edit box's save. */
	let settling = $state(false);
	let text = $state(untrack(() => draft.text));
	// The server's copy (e.g. after Revert): AutosaveField keeps unsaved typing over it.
	$effect(() => {
		text = draft.text;
	});
	/** There is nothing to review or accept: no text, and the edit box is closed. */
	const blank = $derived(!editing && draft.text.trim() === '');
	let editField = $state<AutosaveField | null>(null);
	let sentView = $state<SentView | null>(null);
	/**
	 * The latest step of the text the edit box is based on: taken when the box opens, then the one each save answers.
	 * Saves and Accept's text carry it, so a text changed elsewhere meanwhile (another tab) is refused, not overwritten.
	 */
	let base = $state('0');

	/**
	 * Takes the base token a save answered as the base of the next one.
	 * @param res the save's answer ({ base })
	 */
	async function onSaveAnswer(res: Response): Promise<void> {
		const next = ((await res.json()) as { base?: unknown }).base;
		if (typeof next === 'string') base = next;
	}

	const index = $derived(draft.versions.findIndex((v) => v.id === draft.id));
	const prev = $derived(index > 0 ? draft.versions[index - 1] : undefined);
	const next = $derived(index >= 0 ? draft.versions[index + 1] : undefined);
	const generation = $derived(draft.generation);
	const incomplete = $derived(generation?.status === 'aborted' || generation?.status === 'error');
	const editorId = $derived(`draft-text-${draft.id}`);
	/** The story's banned phrases found in the text as it stands (the edit box's while it is open). */
	const bannedFound = $derived(draft.banned.length === 0 ? null : bannedLine(findBanned(editing ? text : draft.text, draft.banned)));

	/**
	 * Edit opens the edit box. Done waits for the box's save: once the server holds the text it re-reads the page and
	 * shows the read view; a failed save keeps the box open, with the reason under it.
	 */
	async function toggleEdit(): Promise<void> {
		if (!editing) {
			base = draft.base ?? '0';
			editing = true;
			await tick();
			document.getElementById(editorId)?.focus();
			return;
		}
		if (settling) return;
		settling = true;
		try {
			if (!(await (editField?.flush() ?? Promise.resolve(true)))) return;
			await invalidate('openquire:workbench');
			editing = false;
		} finally {
			settling = false;
		}
	}

	/** The editor has never read this draft (no check of it read well). */
	const unchecked = $derived(!draft.review.checked);

	/**
	 * Editor check (or Review · n open): saves the edit box first, as Done does, then opens the review screen of this
	 * draft; with check, the screen starts the editor's check as it opens (?check=1, which it then drops from the address),
	 * and shows a refusal in its bar. A failed save keeps the box open with the reason under it, and the button flashes red.
	 * @param check start the check on arrival
	 */
	async function openReview(check: boolean): Promise<'fail' | void> {
		if (editing && !(await (editField?.flush() ?? Promise.resolve(true)))) return 'fail';
		await goto(`/review/${draft.id}${check ? '?check=1' : ''}`);
	}

	/** What a SubmitFunction hands back: the function that applies the action's result. */
	type Applied = Exclude<Awaited<ReturnType<SubmitFunction>>, void>;

	/** ‹ › and Revert: the refusal shows under the draft; the page is re-read. */
	const applied: Applied = async ({ result, update }) => {
		onresult(result);
		await update({ reset: false });
		if (result.type === 'success') editing = false;
	};
	/** ‹ ›: applies the result as above. */
	const apply: SubmitFunction = () => applied;

	/**
	 * Revert: the edit box's unsaved typing is dropped first, so that neither its pause nor its flush as it closes
	 * writes it back over the generated text. A refused Revert leaves the box open: its typing is pending again, so
	 * the next save (or Done) still sends it.
	 */
	const revertEnhance: SubmitFunction = async () => {
		const restore = await editField?.discard();
		return async (opts) => {
			if (opts.result.type !== 'success') restore?.();
			await applied(opts);
		};
	};

	/**
	 * Accept: an open edit box is saved first, so the text and the base sent are the ones its last save answered (a save
	 * still in flight would otherwise leave an older base). The card goes with the thread, so the notice is shown here
	 * once the page has been re-read.
	 */
	const acceptEnhance: SubmitFunction = async ({ formData }) => {
		if (editing && editField) {
			await editField.flush();
			formData.set('text', text);
			formData.set('base', base);
		}
		return acceptApplied;
	};
	/** Applies Accept's result: the new chapter's page carries the notes offer; otherwise the workbench is re-read. */
	const acceptApplied: Applied = async ({ result, update }) => {
		if (result.type === 'success' && typeof result.data?.offer === 'number') {
			await goto(`/stories/${storyId}?offer=${result.data.offer}`, { invalidateAll: true });
			showNotice(result.data);
			return;
		}
		onresult(result);
		await update();
		if (result.type === 'success') showNotice(result.data);
	};
</script>

<article class="draft-card draft-final" id="draft-card" data-draft={draft.id} data-generation-failed={generation?.status === 'error' ? '' : undefined}>
	<header class="draft-head">
		<h2 class="card-title">Draft</h2>
		<Badge variant="secondary" data-version>v{draft.version} of {draft.versions.length}</Badge>
		{#if draft.edited}<Badge variant="outline" class="border-amber-500 text-amber-600 dark:text-amber-400">edited</Badge>{/if}
		{#if draft.model}<span class="muted">{draft.model}</span>{/if}
		<span class="draft-nav">
			<form method="post" action="?/selectDraft" use:enhance={apply} class="contents">
				<input type="hidden" name="thread" value={threadId} />
				<input type="hidden" name="draft" value={prev?.id ?? ''} />
				<Button type="submit" variant="ghost" size="xs" disabled={!prev} aria-label="Previous version">‹</Button>
			</form>
			<form method="post" action="?/selectDraft" use:enhance={apply} class="contents">
				<input type="hidden" name="thread" value={threadId} />
				<input type="hidden" name="draft" value={next?.id ?? ''} />
				<Button type="submit" variant="ghost" size="xs" disabled={!next} aria-label="Next version">›</Button>
			</form>
		</span>
	</header>
	{#if savedGuide !== draft.guideSnapshot}<p class="muted">guide changed since this version</p>{/if}
	<details class="guide-used">
		<summary>guide used</summary>
		<pre>{draft.guideSnapshot}</pre>
	</details>
	{#if draft.reasoning !== ''}<Reasoning text={draft.reasoning} tokens={draft.reasoningTokens} />{/if}
	{#if generation?.status === 'error' && generation.error}<p class="error" role="alert">{generation.error}</p>{/if}
	{#if generation?.status === 'aborted'}<p class="muted">Stopped before the draft finished.</p>{/if}
	{#if editing}
		<div class="draft-editor">
			<AutosaveField
				bind:this={editField}
				url="/api/drafts/{draft.id}/autosave"
				field="text"
				bind:value={text}
				id={editorId}
				multiline
				story
				autogrow
				rows={18}
				aria-label="Draft text"
				extra={() => ({ base: String(base) })}
				onresponse={onSaveAnswer}
				{onsaved}
			/>
		</div>
	{:else if draft.text.trim() === ''}
		<div class="draft-prose" id="draft-empty">
			{#if draft.empty?.limit}
				<p class="error" role="alert">
					The writer used its whole output limit ({draft.empty.limit.toLocaleString('en')} tokens) on thinking and wrote no text. Raise "Max output tokens" or lower the
					reasoning effort in the <a href="/stories/{storyId}/writer">writer settings</a>, then regenerate.
				</p>
			{:else if draft.empty}
				<p class="error" role="alert">The writer returned no text. Regenerate to try again.</p>
			{:else}
				<p class="muted story-text">No text yet.</p>
			{/if}
		</div>
	{:else}
		<div use:bannedMarks={{ phrases: draft.banned, key: draft.html }}><Markdown html={draft.html} class="draft-prose" /></div>
	{/if}
	{#if bannedFound && !generation?.live}
		<p class="text-sm banned-line" data-banned-found role="status">{bannedFound} <a href="/stories/{storyId}/writer#banned-phrases">Edit the list</a></p>
	{/if}
	{#if unchecked && !generation?.live && draft.text.trim() !== ''}<p class="muted text-sm unchecked" data-unchecked>The editor has not read this draft yet.</p>{/if}
	<div class="block-actions">
		{#if draft.edited}
			<form method="post" action="?/revert" use:enhance={revertEnhance} class="contents">
				<input type="hidden" name="draft" value={draft.id} />
				<Button type="submit" variant="ghost">Revert to generated</Button>
			</form>
		{/if}
		{#if generation}
			<Button variant="ghost" href="/generations/{generation.id}/request" onclick={(e: MouseEvent) => sentView?.open(e)}>what was sent</Button>
		{/if}
		{#if !generation?.live && !blank}
			{#if unchecked}
				<ActionButton label="Editor check" busyLabel="Opening…" variant="outline" model onclick={() => openReview(true)} />
			{:else}
				<ActionButton label={`Review · ${draft.review.open} open`} busyLabel="Opening…" variant="outline" onclick={() => openReview(false)} />
			{/if}
		{/if}
		<Button
			variant="outline"
			aria-pressed={editing}
			aria-controls={editing ? editorId : undefined}
			title="Your edits are kept separately from what the co-author wrote"
			onclick={toggleEdit}>{editing ? 'Done' : 'Edit'}</Button
		>
		<form method="post" action="?/generate" use:enhance={regenerate} class="contents">
			<input type="hidden" name="thread" value={threadId} />
			<input type="hidden" name="guide" value={guide} />
			<input type="hidden" name="from" value="draft" />
			<ActionButton label="↻ Regenerate" busyLabel="Starting…" variant="outline" disabled={waiting} model />
		</form>
		{#if !blank}
		<form method="post" action="?/accept" use:enhance={acceptEnhance} class="contents">
			<input type="hidden" name="draft" value={draft.id} />
			<!-- the edit box's text travels with the click, so what was typed just before is part of the chapter -->
			{#if editing}<input type="hidden" name="text" value={text} /><input type="hidden" name="base" value={base} />{/if}
			<ActionButton label="✓ Accept as chapter" busyLabel="Accepting…" variant="accent" confirm={draftAcceptConfirm({ incomplete, checked: !unchecked })} confirmLabel="Accept" />
		</form>
		{/if}
	</div>
	{#if generation}<SentView bind:this={sentView} generationId={generation.id} />{/if}
</article>

<style>
	.draft-nav {
		display: inline-flex;
		gap: 2px;
		margin-left: auto;
	}
	.guide-used {
		margin-bottom: 0.35rem;
		color: var(--muted-foreground);
		font-size: 0.75rem;
	}
	.guide-used > summary {
		width: fit-content;
		cursor: pointer;
	}
	.guide-used pre {
		white-space: pre-wrap;
		font-family: var(--font-story);
	}
	.draft-editor {
		margin-bottom: 0.75rem;
	}
	.unchecked {
		margin: 0;
	}
	.banned-line {
		margin: 0 0 0.35rem;
		color: var(--save-failed);
	}
	.banned-line a {
		color: var(--muted-foreground);
		text-decoration: underline;
	}
	.draft-card :global(mark.banned) {
		border-bottom: 2px solid var(--save-failed);
		border-radius: 2px;
		background: color-mix(in srgb, var(--save-failed) 18%, transparent);
		color: inherit;
	}
	.draft-editor :global(textarea) {
		max-width: 70ch;
		font-family: var(--font-story);
		font-size: 17px;
		line-height: 1.65;
	}
	.block-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: flex-end;
		gap: 0.5rem;
		margin-top: 0.75rem;
	}
	/* Read view: the draft rendered from Markdown, full height (the page scrolls, never the draft). */
	.draft-card :global(.draft-prose) {
		margin-bottom: 0.75rem;
	}
	.draft-card :global(.draft-prose > :first-child) {
		margin-top: 0;
	}
	.draft-card :global(.draft-prose p) {
		margin: 0 0 1em;
	}
	.draft-card :global(.draft-prose :is(h1, h2, h3, h4)) {
		margin: 1.4em 0 0.5em;
		font-weight: 600;
		line-height: 1.25;
	}
	.draft-card :global(.draft-prose h1) {
		font-size: 1.5em;
	}
	.draft-card :global(.draft-prose h2) {
		font-size: 1.25em;
	}
	.draft-card :global(.draft-prose :is(h3, h4)) {
		font-size: 1.1em;
	}
	.draft-card :global(.draft-prose :is(ul, ol)) {
		margin: 0 0 1em;
		padding-left: 1.5em;
	}
	.draft-card :global(.draft-prose ul) {
		list-style: disc;
	}
	.draft-card :global(.draft-prose ol) {
		list-style: decimal;
	}
	.draft-card :global(.draft-prose blockquote) {
		margin: 0 0 1em;
		padding-left: 1em;
		border-left: 3px solid var(--border);
		color: var(--muted-foreground);
	}
	.draft-card :global(.draft-prose hr) {
		margin: 1.5em auto;
		width: 30%;
		border: 0;
		border-top: 1px solid var(--border);
	}
</style>
