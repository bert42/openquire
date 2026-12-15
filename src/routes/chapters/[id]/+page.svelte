<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { goto, invalidate } from '$app/navigation';
	import { untrack } from 'svelte';
	import Shell from '#lib/components/Shell.svelte';
	import { Button } from '#lib/components/ui/button/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AutosaveField from '#lib/components/AutosaveField.svelte';
	import Callout from '#lib/components/Callout.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import Markdown from '#lib/components/Markdown.svelte';
	import NotesAction from '#lib/components/notes/NotesAction.svelte';
	import NotesOffer from '#lib/components/notes/NotesOffer.svelte';
	import Storyline from '#lib/components/storyline/Storyline.svelte';
	import { DISCARD_REWORK_CONFIRM } from '#lib/client/confirm-texts';
	import { toast, type Toast } from '#lib/client/toast';
	import type { PageProps } from './$types';

	/**
	 * A chapter: its rendered text in the reading measure, or (with ?edit=1) the autosaving editor. Rework opens a
	 * working copy in the review screen; while one is open the page offers Resume and Discard instead of Edit.
	 */
	let { data, form }: PageProps = $props();

	/** The refusal of Rework or Discard; a storyline refusal (scoped 'storyline') shows in the storyline instead. */
	const refusal = $derived.by(() => {
		const f = form as { error?: string; scope?: string } | null;
		return f?.scope === 'rework' ? (f.error ?? null) : null;
	});

	/** Discard: the callout (and its button) goes with the rework, so the notice is shown here once the page has been re-read. */
	const discardEnhance: SubmitFunction = () => async ({ result, update }) => {
		await update();
		const notice = result.type === 'success' ? (result.data?.notice as Toast | undefined) : undefined;
		if (notice) toast(notice);
	};

	let body = $state(untrack(() => data.chapter.body));
	let editor = $state<AutosaveField | null>(null);
	// The server's copy: AutosaveField keeps unsaved typing over it.
	$effect(() => {
		body = data.chapter.body;
	});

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
							</form>
						{/if}
						<NotesAction storyId={data.story.id} chapterId={data.chapter.id} label="Suggest notes updates" />
						<Button variant="ghost" size="sm" href="/chapters/{data.chapter.id}/revisions">Revisions</Button>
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
				{#if data.editing}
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
	.rework-callout {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem 1rem;
	}
</style>
