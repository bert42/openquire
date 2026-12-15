<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';

	type Props = {
		storyId: number;
		/** The first planned chapter not yet written, or null with none. */
		next: { id: number; number: number; title: string } | null;
		/** The planned chapter this thread already used in its guide. */
		using: number | null;
		/** The guide box's current text, sent with Use in guide so that typing not yet saved is kept. */
		guide: string;
		/** Saves the guide box now (before Use in guide, so its autosave cannot overwrite the result). */
		flushGuide?: () => Promise<boolean>;
		/** Use in guide has changed the guide. */
		onguide?: () => void;
	};

	/**
	 * The line above the Guide that says what the plan has next: "Planned: <title>" with Use in guide (which adds the
	 * card's title and beats to the guide and remembers that this chapter is written from it), or "Nothing planned";
	 * both with a link to the Plan page.
	 */
	let { storyId, next, using, guide, flushGuide, onguide }: Props = $props();

	let refusal = $state<{ error?: string; link?: { href: string; label: string } } | null>(null);

	const use: SubmitFunction = async () => {
		await flushGuide?.();
		return async ({ result, update }) => {
			refusal = result.type === 'failure' ? (result.data ?? {}) : null;
			await update({ reset: false });
			if (result.type === 'success') onguide?.();
		};
	};
</script>

<div class="planned-line" id="planned-line">
	{#if next}
		<span class="what"><span class="lead">Planned:</span> {next.title.trim() === '' ? `Chapter ${next.number}` : next.title}</span>
		{#if using === next.id}<span class="muted in-guide">in the guide</span>{/if}
		<form method="post" action="?/usePlanned" use:enhance={use} class="contents">
			<input type="hidden" name="card" value={next.id} />
			<input type="hidden" name="guide" value={guide} />
			<ActionButton label="Use in guide" busyLabel="Copying…" variant="ghost" size="xs" />
		</form>
	{:else}
		<span class="what muted">Nothing planned</span>
	{/if}
	<a class="plan-link" href="/stories/{storyId}/plan">Plan</a>
	<ErrorSlot error={refusal?.error} link={refusal?.link} />
</div>

<style>
	.planned-line {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.35rem 0.6rem;
		padding: 0 0.25rem;
		font-size: 0.85rem;
	}
	.what {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.lead {
		color: var(--muted-foreground);
	}
	.in-guide {
		font-size: 0.78rem;
	}
	.plan-link {
		margin-left: auto;
		color: var(--muted-foreground);
		text-decoration: underline;
	}
	.planned-line :global(.error-slot) {
		flex-basis: 100%;
	}
</style>
