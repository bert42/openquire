<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto, invalidate } from '$app/navigation';
	import { untrack } from 'svelte';
	import Shell from '#lib/components/Shell.svelte';
	import { Button } from '#lib/components/ui/button/index';
	import { Input } from '#lib/components/ui/input/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AutosaveField from '#lib/components/AutosaveField.svelte';
	import Callout from '#lib/components/Callout.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import Markdown from '#lib/components/Markdown.svelte';
	import NotesAction from '#lib/components/notes/NotesAction.svelte';
	import NotesOffer from '#lib/components/notes/NotesOffer.svelte';
	import Storyline from '#lib/components/storyline/Storyline.svelte';
	import ChapterSummary from '#lib/components/storyline/ChapterSummary.svelte';
	import { DISCARD_REWORK_CONFIRM, deleteChapterConfirm } from '#lib/client/confirm-texts';
	import { submitting } from '#lib/client/results.svelte';
	import { refusalIn, type ChapterScope } from '#lib/results/scopes';
	import { extractTitle, setTitle } from '#lib/text/titles';
	import type { PageProps } from './$types';

	/**
	 * A chapter: its rendered text in the reading measure, or (with ?edit=1) the autosaving editor with a Title box
	 * above it (the title is the text's heading line; the box rewrites that line). Editor check opens the same working copy and starts the editor's check on it. Rework opens a
	 * working copy in the review screen; while one is open the page offers Resume and Discard instead of Edit. Delete moves
	 * the chapter to the story's trash after a confirmation and opens the trash, where Restore brings it back. Under the
	 * head sits the chapter's Summary (what the writer gets once the chapter is an older one), folded away.
	 */
	let { data, form }: PageProps = $props();

	/** The refusal of Rework or Discard; a storyline refusal (scoped 'storyline') shows in the storyline instead. */
	const refusal = $derived(refusalIn<ChapterScope>(form, 'rework')?.error ?? null);

	/** Discard: the callout (and its button) goes with the rework, so the notice is shown here once the page has been re-read. */
	const discardEnhance = submitting({ reset: true });

	let body = $state(untrack(() => data.chapter.body));
	let editor = $state<AutosaveField | null>(null);
	// The server's copy: AutosaveField keeps unsaved typing over it.
	$effect(() => {
		body = data.chapter.body;
	});

	/** The Title box: the text's heading, or empty when it has none. While the box has the focus it keeps what was typed. */
	let title = $state(untrack(() => extractTitle(data.chapter.body) ?? ''));
	let titleFocused = $state(false);
	$effect(() => {
		const fromText = extractTitle(body) ?? '';
		if (!untrack(() => titleFocused)) title = fromText;
	});

	/** A keystroke in the Title box: the heading line of the text follows, and the text is saved like typing. */
	function onTitleInput(e: Event): void {
		title = (e.currentTarget as HTMLInputElement).value;
		editor?.set(setTitle(body, title));
	}

	/** Leaving the Title box: saves now, and the box shows the title as the text holds it. */
	function onTitleBlur(): void {
		titleFocused = false;
		title = extractTitle(body) ?? '';
		void editor?.flush();
	}

	/**
	 * Leaves the editor once the text is saved, so the read view shows what was typed. A failed save keeps the editor
	 * open, with the reason under the field.
	 */
	async function doneEditing(e: MouseEvent): Promise<void> {
		e.preventDefault();
		if (editor && !(await editor.flush())) return;
		await goto(`/chapters/${data.chapter.id}`);
	}
</script>

<svelte:head><title>{data.chapter.title} · OpenQuire</title></svelte:head>

{#key data.chapter.id}
	<Shell section="stories" story={data.story} page={data.chapter.title}>
		{#snippet left()}<Button variant="outline" size="sm" class="w-full" href="/stories/{data.story.id}">← {data.story.title}</Button>{/snippet}
		{#snippet center()}
			<div class="chapter-page grid gap-4">
				{#if data.offer}
					<NotesOffer storyId={data.story.id} chapterId={data.offer.chapterId} number={data.offer.number} />
				{/if}
				<div class="page-head">
					<h1>{data.chapter.title}</h1>
					<span class="flex items-center gap-2">
						{#if data.editing}
							<Button variant="outline" size="sm" href="/chapters/{data.chapter.id}" onclick={doneEditing}>Done editing</Button>
						{:else if !data.rework}
							<Button variant="outline" size="sm" href="/chapters/{data.chapter.id}?edit=1">Edit</Button>
							<form method="post" action="?/rework" use:enhance class="contents">
								<ActionButton label="Rework" busyLabel="Opening…" variant="outline" size="sm" />
								<ActionButton model label="Editor check" busyLabel="Opening…" variant="outline" size="sm" formaction="?/check" />
							</form>
						{/if}
						<NotesAction storyId={data.story.id} chapterId={data.chapter.id} label="Suggest notes updates" />
						<Button variant="ghost" size="sm" href="/chapters/{data.chapter.id}/revisions">Revisions</Button>
						<form method="post" action="?/delete" use:enhance class="contents">
							<ActionButton label="Delete" busyLabel="Deleting…" variant="ghost" size="sm" confirm={deleteChapterConfirm(data.chapter.title)} confirmLabel="Delete" />
						</form>
					</span>
				</div>
				{#if data.rework}
					<Callout tone="info" id="rework-callout">
						<div class="rework-callout">
							<strong>Rework in progress</strong>
							<span class="flex items-center gap-2">
								<Button size="sm" href="/review/{data.rework.draftId}">Resume</Button>
								<form method="post" action="?/discardRework" use:enhance={discardEnhance} class="contents">
									<ActionButton label="Discard" busyLabel="Discarding…" variant="ghost" size="sm" confirm={DISCARD_REWORK_CONFIRM} confirmLabel="Discard" />
								</form>
							</span>
						</div>
					</Callout>
				{/if}
				<ErrorSlot error={refusal} />
				<ChapterSummary chapterId={data.chapter.id} summary={data.summary} {form} />
				{#if data.editing}
					<div class="grid gap-1.5">
						<label for="chapter-title" class="label">Title</label>
						<Input
							id="chapter-title"
							value={title}
							placeholder={`Chapter ${data.chapter.position}`}
							aria-describedby="chapter-title-hint"
							autocomplete="off"
							maxlength={200}
							oninput={onTitleInput}
							onfocus={() => (titleFocused = true)}
							onblur={onTitleBlur}
						/>
						<p id="chapter-title-hint" class="title-hint">The title is the heading line of the text (# Title). Left empty, the chapter is called "Chapter {data.chapter.position}".</p>
					</div>
					<!-- the title follows the text's heading: re-read the chapter once it is saved -->
					<AutosaveField
						bind:this={editor}
						url="/api/chapters/{data.chapter.id}/autosave"
						field="body"
						bind:value={body}
						label="Chapter text (Markdown)"
						id="chapter-body"
						multiline
						story
						autogrow
						rows={28}
						onsaved={() => invalidate('openquire:chapter')}
					/>
				{:else}
					<Markdown html={data.html} class="chapter-text" />
				{/if}
			</div>
		{/snippet}
		{#snippet right()}<Storyline storyId={data.story.id} chapters={data.chapters} currentId={data.chapter.id} />{/snippet}
	</Shell>
{/key}

<style>
	.title-hint {
		margin: 0;
		color: var(--muted-foreground);
		font-size: 0.85rem;
	}
	.rework-callout {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem 1rem;
	}
</style>
