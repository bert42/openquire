<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import * as Card from '#lib/components/ui/card/index';
	import { Button } from '#lib/components/ui/button/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import Check from '@lucide/svelte/icons/check';
	import type { DirectionView } from '#lib/server/data';

	/**
	 * One direction from an ask: its chapters and beats, each with a "+" (a beat goes to the target chapter, a chapter
	 * becomes a new one; added ones are dimmed, a beat with a check), and Take (add them all to the outline) and Dismiss.
	 * An added beat or chapter shows "−" instead, which takes it out of the plan again. addSubmit is the submit function
	 * of the beats' "+" forms and removeSubmit of every "−" form (the chapters' "+" use submit); targetLabel names the
	 * target for assistive tech.
	 */
	let {
		direction,
		submit,
		addSubmit,
		removeSubmit,
		targetLabel,
	}: { direction: DirectionView; submit: SubmitFunction; addSubmit: SubmitFunction; removeSubmit: SubmitFunction; targetLabel: string } = $props();
</script>

<Card.Root size="sm" data-direction={direction.id} class="direction">
	<Card.Header><Card.Title>{direction.title.trim() === '' ? 'A direction' : direction.title}</Card.Title></Card.Header>
	<Card.Content class="grid gap-2">
		{#if direction.pitch.trim() !== ''}<p class="pitch">{direction.pitch}</p>{/if}
		<ol class="chapters">
			{#each direction.chapters as chapter, i (i)}
				<li>
					<div class="chapter-head" data-chapter-head data-used={chapter.used ? '' : undefined}>
						<span class="chapter-title text">{#if chapter.used}<span class="sr-only">added </span>{/if}{chapter.title.trim() === '' ? 'A chapter' : chapter.title}</span>
						<form method="POST" action={chapter.used ? '?/removeDirectionChapter' : '?/addDirectionChapter'} use:enhance={chapter.used ? removeSubmit : submit}>
							<input type="hidden" name="id" value={direction.id} />
							<input type="hidden" name="c" value={i} />
							{#if chapter.used}
								<Button type="submit" variant="ghost" size="icon-xs" aria-label="Remove this chapter from the plan">−</Button>
							{:else}
								<Button type="submit" variant="ghost" size="icon-xs" aria-label="Add as a new chapter">+</Button>
							{/if}
						</form>
					</div>
					{#if chapter.beats.length > 0}
						<ul class="beats">
							{#each chapter.beats as beat, j (j)}
								<li class="beat" data-beat data-used={beat.used ? '' : undefined}>
									<div class="beat-row">
										<span class="text">{#if beat.used}<Check class="check" aria-hidden="true" /><span class="sr-only">added </span>{/if}{beat.text}</span>
										{#if beat.added}
											<form method="POST" action="?/removeBeat" use:enhance={removeSubmit}>
												<input type="hidden" name="id" value={direction.id} />
												<input type="hidden" name="c" value={i} />
												<input type="hidden" name="b" value={j} />
												<Button type="submit" variant="ghost" size="icon-xs" aria-label="Remove from the plan">−</Button>
											</form>
										{:else if !beat.used}
											<form method="POST" action="?/addBeat" use:enhance={addSubmit}>
												<input type="hidden" name="id" value={direction.id} />
												<input type="hidden" name="c" value={i} />
												<input type="hidden" name="b" value={j} />
												<input type="hidden" name="target" value="" />
												<Button type="submit" variant="ghost" size="icon-xs" aria-label="Add to {targetLabel}">+</Button>
											</form>
										{/if}
									</div>
								</li>
							{/each}
						</ul>
					{/if}
				</li>
			{/each}
		</ol>
		<div class="actions">
			<form method="POST" action="?/takeDirection" use:enhance={submit}>
				<input type="hidden" name="id" value={direction.id} />
				<ActionButton label="Take" busyLabel="Taking…" size="sm" />
			</form>
			<form method="POST" action="?/dismissDirection" use:enhance={submit}>
				<input type="hidden" name="id" value={direction.id} />
				<ActionButton variant="ghost" size="sm" label="Dismiss" busyLabel="Dismissing…" />
			</form>
		</div>
	</Card.Content>
</Card.Root>

<style>
	.pitch {
		font-size: 0.9rem;
	}
	.chapters {
		display: grid;
		gap: 0.5rem;
		margin: 0;
		padding-left: 1.2rem;
		font-size: 0.9rem;
	}
	.chapter-title {
		font-weight: 600;
	}
	.chapter-head,
	.beat-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	[data-used] .text {
		opacity: 0.55;
	}
	.text :global(.check) {
		display: inline;
		width: 0.9em;
		height: 0.9em;
		margin-right: 0.3em;
		vertical-align: -0.1em;
	}
	.beats {
		margin: 0.2rem 0 0;
		padding-left: 1.1rem;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
</style>
