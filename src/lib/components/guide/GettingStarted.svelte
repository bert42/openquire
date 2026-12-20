<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import * as Card from '#lib/components/ui/card/index';
	import { GUIDE_STEPS, guideHidden, nextStep, setGuideHidden, showMeHref } from '#lib/client/guide';
	import type { GuideProgress } from '#lib/server/data';

	/**
	 * The Getting started card of the Stories page: the seven steps with a tick on those done, an arrow and a Show me link on
	 * the next open one, the count and Hide; or, while it is not shown, the small button that brings it back. It is open
	 * until it is finished or hidden; the hidden choice is read from the browser after mount, so the server's page and
	 * the first browser render agree.
	 */
	let { progress }: { progress: GuideProgress } = $props();

	// A finished guide starts folded away; otherwise the card is open until the browser says it was hidden.
	let shown = $state(untrack(() => !progress.finished));
	onMount(() => {
		if (guideHidden()) shown = false;
	});

	const next = $derived(progress.finished ? null : nextStep(progress));
	const trial = $derived(progress.onTrial);
	const doneCount = $derived(progress.steps.filter((s) => s.done).length);
	/**
	 * Whether a step is done.
	 * @param key the step's key
	 */
	const isDone = (key: string): boolean => progress.steps.find((s) => s.key === key)?.done === true;

	/** Hide: remember it in the browser and close the card. */
	function hide(): void {
		setGuideHidden(true);
		shown = false;
	}

	/** Getting started: forget the choice and show the card again. */
	function show(): void {
		setGuideHidden(false);
		shown = true;
	}
</script>

{#if shown}
	<Card.Root size="sm" id="getting-started">
		<Card.Header>
			<div class="gs-head">
				<Card.Title role="heading" aria-level={2}>Getting started</Card.Title>
				<span class="muted text-sm" data-count>{doneCount} of 7</span>
			</div>
		</Card.Header>
		<Card.Content>
			<ol class="gs-steps">
				{#each GUIDE_STEPS as step (step.key)}
					{@const done = isDone(step.key)}
					{@const isNext = next === step.key}
					<li class="gs-step" data-step={step.key} data-done={done ? '' : undefined} data-next={isNext ? '' : undefined}>
						<span class="gs-mark" aria-hidden="true">{done ? '✓' : isNext ? '→' : '·'}</span>
						{#if done}<span class="sr-only">done: </span>{:else if isNext}<span class="sr-only">next: </span>{/if}
						<span class="gs-text">
							{#if trial && step.key === 'connection'}
								<span class="gs-label"><strong>Try it on our key</strong>: 1 brainstorm answer, 1 chapter and 1 editor check, free.</span>
								<a class="gs-own" href="/settings/connections?guide=connection">or add your own connection</a>
							{:else if trial && step.key === 'models'}
								<span class="gs-label">The trial picks the model.</span>
							{:else}
								<span class="gs-label">{step.label}</span>
							{/if}
							{#if step.key === 'edit' && progress.finished && !done}<span class="muted text-sm"> skipped</span>{/if}
							{#if isNext}<span class="muted text-sm gs-hint">{step.hint}</span>{/if}
						</span>
						{#if isNext}<a class="gs-show" href={showMeHref(progress, step.key)}>Show me</a>{/if}
					</li>
				{/each}
			</ol>
			<div class="gs-foot">
				{#if progress.finished}<p class="gs-finished">You have done the whole loop.</p>{/if}
				<button type="button" class="gs-button" onclick={hide}>Hide</button>
			</div>
		</Card.Content>
	</Card.Root>
{:else}
	<div class="gs-toggle-row"><button type="button" class="gs-button" id="getting-started-toggle" onclick={show}>Getting started</button></div>
{/if}

<style>
	.gs-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 1rem;
	}
	.gs-steps {
		display: grid;
		gap: 0.4rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.gs-step {
		display: flex;
		align-items: baseline;
		gap: 0.6rem;
		color: var(--muted-foreground);
	}
	.gs-step[data-done] {
		color: var(--foreground);
	}
	.gs-step[data-next] {
		color: var(--foreground);
		font-weight: 600;
	}
	.gs-mark {
		width: 1rem;
		text-align: center;
		color: var(--brand);
	}
	.gs-text {
		flex: 1;
		min-width: 0;
	}
	.gs-own {
		margin-left: 0.4rem;
		font-size: 0.875rem;
		font-weight: 400;
		color: var(--brand);
	}
	.gs-hint {
		display: block;
		font-weight: 400;
	}
	.gs-show {
		padding: 0.2rem 0.7rem;
		border: 1px solid var(--brand);
		border-radius: var(--radius);
		color: var(--brand);
		font-size: 0.875rem;
		font-weight: 600;
		text-decoration: none;
		white-space: nowrap;
	}
	.gs-show:hover,
	.gs-show:focus-visible {
		background: color-mix(in srgb, var(--brand) 12%, var(--card));
	}
	.gs-foot {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		margin-top: 0.75rem;
	}
	.gs-finished {
		margin: 0;
		font-weight: 600;
	}
	.gs-foot .gs-button {
		margin-left: auto;
	}
	.gs-toggle-row {
		display: flex;
		justify-content: flex-end;
	}
	.gs-button {
		padding: 0.25rem 0.7rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--card);
		font-size: 0.875rem;
	}
	.gs-button:hover,
	.gs-button:focus-visible {
		border-color: var(--brand);
	}
</style>
