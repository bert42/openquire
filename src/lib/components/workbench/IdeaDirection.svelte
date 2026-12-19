<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { Button } from '#lib/components/ui/button/index';
	import Check from '@lucide/svelte/icons/check';
	import X from '@lucide/svelte/icons/x';
	import type { DirectionView } from '#lib/server/data';

	type Props = {
		direction: DirectionView;
		/** The thread the guide box belongs to: only a beat that went into its guide can be taken out here. */
		threadId: number;
		/** The submit function of the beats' "+" and the chapters' "+ all". */
		add: SubmitFunction;
		/** The submit function of the beats' "−". */
		remove: SubmitFunction;
		/** The submit function of the dismiss. */
		dismiss: SubmitFunction;
		/** A Generate or a Use in guide / Use as guide is out: the "+", "−" and "+ all" are disabled until it is back. */
		blocked?: boolean;
	};

	/**
	 * One direction in the Ideas tab, compact: its title, the pitch, then each chapter's title with "+ all" and its beats
	 * as rows. An unused beat has a "+" (it goes into the guide); a used one is dimmed with a check, and the beats this
	 * chapter's guide took also have a "−" (take it out again). A beat used anywhere else (a planned card, an earlier
	 * chapter's guide) has no button. The small × dismisses the direction.
	 */
	let { direction, threadId, add, remove, dismiss, blocked = false }: Props = $props();

	/**
	 * The id of a beat's text, which describes its "+" or "−" (their names stay "Add to the guide" and "Remove from the
	 * guide").
	 * @param c the chapter's index
	 * @param b the beat's index
	 */
	const textId = (c: number, b: number): string => `idea-beat-${direction.id}-${c}-${b}`;
</script>

<article class="idea-direction" data-idea-direction={direction.id}>
	<header class="head">
		<h3 class="title">{direction.title.trim() === '' ? 'A direction' : direction.title}</h3>
		<form method="POST" action="?/dismissIdea" use:enhance={dismiss}>
			<input type="hidden" name="id" value={direction.id} />
			<Button type="submit" variant="ghost" size="icon-xs" aria-label="Dismiss this direction" title="Dismiss this direction"><X aria-hidden="true" /></Button>
		</form>
	</header>
	{#if direction.pitch.trim() !== ''}<p class="pitch">{direction.pitch}</p>{/if}
	{#each direction.chapters as chapter, i (i)}
		<section class="chapter" data-idea-chapter="{direction.id}:{i}">
			<div class="chapter-head">
				<h4 class="chapter-title">{chapter.title.trim() === '' ? 'A chapter' : chapter.title}</h4>
				{#if chapter.beats.some((b) => !b.used)}
					<form method="POST" action="?/addIdeaChapter" use:enhance={add}>
						<input type="hidden" name="id" value={direction.id} />
						<input type="hidden" name="c" value={i} />
						<Button type="submit" variant="ghost" size="xs" class="add-all" aria-label="Add every beat to the guide" disabled={blocked}>+ all</Button>
					</form>
				{/if}
			</div>
			{#if chapter.beats.length > 0}
				<ul class="beats">
					{#each chapter.beats as beat, j (j)}
						<li class="beat" data-idea-beat="{direction.id}:{i}:{j}" data-used={beat.used ? '' : undefined}>
							<span class="mark">
								{#if beat.used}
									<Check class="check" aria-hidden="true" />
								{:else}
									<form method="POST" action="?/addIdeaBeat" use:enhance={add}>
										<input type="hidden" name="id" value={direction.id} />
										<input type="hidden" name="c" value={i} />
										<input type="hidden" name="b" value={j} />
										<Button type="submit" variant="outline" size="icon-xs" class="plus" aria-label="Add to the guide" aria-describedby={textId(i, j)} title="Add to the guide" disabled={blocked}>+</Button>
									</form>
								{/if}
							</span>
							<span class="text" id={textId(i, j)}>{#if beat.used}<span class="sr-only">added </span>{/if}{beat.text}</span>
							{#if beat.used && beat.guideThread === threadId}
								<form method="POST" action="?/removeIdeaBeat" use:enhance={remove}>
									<input type="hidden" name="id" value={direction.id} />
									<input type="hidden" name="c" value={i} />
									<input type="hidden" name="b" value={j} />
									<Button type="submit" variant="ghost" size="icon-xs" class="minus" aria-label="Remove from the guide" aria-describedby={textId(i, j)} title="Remove from the guide" disabled={blocked}>−</Button>
								</form>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	{/each}
</article>

<style>
	.idea-direction {
		display: grid;
		gap: 0.4rem;
		padding-bottom: 0.9rem;
		border-bottom: 1px solid var(--border);
	}
	.head,
	.chapter-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.title {
		font-size: 0.95rem;
		font-weight: 600;
	}
	.pitch {
		color: var(--muted-foreground);
		font-size: 0.85rem;
		line-height: 1.45;
	}
	.chapter {
		display: grid;
		gap: 0.3rem;
		margin-top: 0.2rem;
	}
	.chapter-title {
		font-size: 0.85rem;
		font-weight: 600;
	}
	.chapter-head :global(.add-all) {
		color: var(--brand);
	}
	.beats {
		display: grid;
		gap: 0.35rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.beat {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
		font-size: 0.85rem;
		line-height: 1.45;
	}
	.mark {
		display: inline-flex;
		flex: none;
		justify-content: center;
		width: 1.25rem;
		padding-top: 0.05rem;
	}
	.mark :global(.plus) {
		width: 1.15rem;
		height: 1.15rem;
		border-radius: 4px;
		color: var(--brand);
		font-size: 0.85rem;
		line-height: 1;
	}
	.mark :global(.plus:hover) {
		border-color: var(--brand);
	}
	.mark :global(.check) {
		width: 0.95rem;
		height: 0.95rem;
		margin-top: 0.1rem;
		color: var(--save-saved);
	}
	.text {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	[data-used] .text {
		color: var(--muted-foreground);
	}
	.beat form:last-child {
		flex: none;
	}
	.beat :global(.minus) {
		width: 1.15rem;
		height: 1.15rem;
	}
</style>
