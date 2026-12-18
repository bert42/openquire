<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { invalidate } from '$app/navigation';
	import Shell from '#lib/components/Shell.svelte';
	import StoryRail from '#lib/components/stories/StoryRail.svelte';
	import Storyline from '#lib/components/storyline/Storyline.svelte';
	import ContextStrip from '#lib/components/workbench/ContextStrip.svelte';
	import NotesOffer from '#lib/components/notes/NotesOffer.svelte';
	import IdeaPad from '#lib/components/workbench/IdeaPad.svelte';
	import WorkPanel from '#lib/components/workbench/WorkPanel.svelte';
	import BrainstormBlock from '#lib/components/workbench/BrainstormBlock.svelte';
	import GuideBlock from '#lib/components/workbench/GuideBlock.svelte';
	import PlannedLine from '#lib/components/workbench/PlannedLine.svelte';
	import NextStep from '#lib/components/guide/NextStep.svelte';
	import type { PageProps } from './$types';

	/**
	 * The story workbench: rail on the left; the context strip, guide and draft, then brainstorm in the centre;
	 * the right panel (Ideas and Chapters, the storyline with export) on the right.
	 */
	let { data }: PageProps = $props();

	const wb = $derived(data.wb);
	const latestId = $derived(wb.chapters.find((c) => c.latest)?.id ?? null);

	/** Something on the page was saved: re-read the workbench (the context meter follows). */
	const refresh = () => invalidate('openquire:workbench');

	let guide = $state(untrack(() => data.wb.thread.guide));
	// The server's copy (e.g. after Use as guide): AutosaveField keeps unsaved typing over it.
	$effect(() => {
		guide = wb.thread.guide;
	});
	let guideBlock = $state<GuideBlock | null>(null);
	let context = $state<ContextStrip | null>(null);

	/** Use as guide changed the guide: bring the guide box into view, ready to edit. */
	async function revealGuide(): Promise<void> {
		await tick();
		const box = document.getElementById('guide');
		box?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
		box?.focus({ preventScroll: true });
	}

	/** Use as draft added a version: bring the draft card into view. */
	async function revealDraft(): Promise<void> {
		await tick();
		document.getElementById('draft-card')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
	}
</script>

<svelte:head><title>{wb.story.title} · OpenQuire</title></svelte:head>

<!-- another story: fresh fields, so autosaves go to the story they were typed for -->
{#key wb.story.id}
	<Shell section="stories" story={wb.story} wideRight>
		{#snippet rail()}<StoryRail storyId={wb.story.id} current="write" />{/snippet}
		{#snippet center()}
			<div class="center-stack">
				{#if data.offer}
					<NotesOffer storyId={wb.story.id} chapterId={data.offer.chapterId} number={data.offer.number} />
				{/if}
				<NextStep progress={data.guide} place={{ page: 'story', storyId: wb.story.id }} />
				<div class="page-head">
					<h1>{wb.story.title}</h1>
				</div>
				<ContextStrip
					bind:this={context}
					storyId={wb.story.id}
					notes={wb.story.notes}
					pending={wb.story.notesPending}
					cast={data.cast.members}
					sent={wb.sent}
					meter={wb.meter}
					onsaved={refresh}
				/>
				<!-- a fresh thread after Accept: fresh fields, so autosaves go to the thread they were typed for -->
				{#key wb.thread.id}
					<PlannedLine
						storyId={wb.story.id}
						next={wb.plan.next}
						using={wb.plan.using}
						{guide}
						flushGuide={() => guideBlock?.flushGuide() ?? Promise.resolve(true)}
						onguide={revealGuide}
					/>
					<GuideBlock
						bind:this={guideBlock}
						storyId={wb.story.id}
						threadId={wb.thread.id}
						chapterNumber={wb.chapterNumber}
						bind:guide
						savedGuide={wb.thread.guide}
						draft={wb.draft}
						pov={wb.thread.pov}
						members={data.cast.members}
						flushNotes={() => context?.flushNotes() ?? Promise.resolve(true)}
						onsaved={refresh}
					/>
					<BrainstormBlock
						threadId={wb.thread.id}
						question={wb.thread.question}
						chapterNumber={wb.chapterNumber}
						answer={wb.answer}
						{guide}
						flushGuide={() => guideBlock?.flushGuide() ?? Promise.resolve(true)}
						flushNotes={() => context?.flushNotes() ?? Promise.resolve(true)}
						onguide={revealGuide}
						ondraft={revealDraft}
						onsaved={refresh}
					/>
				{/key}
			</div>
		{/snippet}
		{#snippet right()}
			<WorkPanel>
				{#snippet ideas()}
					<p class="muted ideas-empty" data-ideas-empty>Ask where the story could go next, then add the beats you like to the guide.</p>
					<IdeaPad bare storyId={wb.story.id} pad={wb.story.idea_pad} onsaved={refresh} />
				{/snippet}
				{#snippet chapters()}
					<Storyline bare storyId={wb.story.id} chapters={wb.chapters} currentId={latestId} />
				{/snippet}
			</WorkPanel>
		{/snippet}
	</Shell>
{/key}


