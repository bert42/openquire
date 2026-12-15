<script lang="ts">
	import { onMount } from 'svelte';
	import { Button } from '#lib/components/ui/button/index';
	import { guideHidden, pageStep, setGuideHidden, type StripPlace } from '#lib/client/guide';
	import type { GuideProgress } from '#lib/server/data';

	/**
	 * The slim "next step" strip of the getting-started guide on the pages after the Stories page: on the Characters page
	 * "Next: Create a story", on a story the generate, edit and save steps with Show me (which rings the control on this
	 * page). Nothing shows once the guide is finished, when this page has no step to point at, or while the guide is
	 * hidden (read from the browser after mount, so the server's page and the first render agree); Hide hides the guide.
	 */
	let { progress, place }: { progress: GuideProgress; place: StripPlace } = $props();

	let hidden = $state(true);
	onMount(() => {
		hidden = guideHidden();
	});

	const step = $derived(pageStep(progress, place));

	/** Hide: the same choice as the Getting started card's Hide. */
	function hide(): void {
		setGuideHidden(true);
		hidden = true;
	}
</script>

{#if step && !hidden}
	<div id="guide-next" class="next-strip" data-step={step.key} role="status">
		<span class="next-text"><span class="next-label">Next: {step.label}</span> <span class="next-hint">{step.hint}</span></span>
		<span class="next-actions">
			<Button size="sm" href={step.href}>{step.action}</Button>
			<button type="button" class="next-hide" onclick={hide}>Hide</button>
		</span>
	</div>
{/if}

<style>
	.next-strip {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem 1rem;
		padding: 0.45rem 0.6rem 0.45rem 0.8rem;
		border: 1px solid color-mix(in srgb, var(--brand) 45%, var(--border));
		border-left: 3px solid var(--brand);
		border-radius: var(--radius);
		background: color-mix(in srgb, var(--brand) 6%, var(--card));
		font-size: 0.875rem;
	}
	.next-text {
		min-width: 0;
		flex: 1 1 20rem;
	}
	.next-label {
		font-weight: 600;
	}
	.next-hint {
		color: var(--muted-foreground);
	}
	.next-actions {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
	}
	.next-hide {
		border: 0;
		background: none;
		color: var(--muted-foreground);
		font: inherit;
		font-size: 0.8rem;
		text-decoration: underline;
		cursor: pointer;
	}
</style>
