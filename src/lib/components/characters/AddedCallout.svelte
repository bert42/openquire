<script lang="ts">
	import Callout from '#lib/components/Callout.svelte';
	import { Button } from '#lib/components/ui/button/index';

	/**
	 * The confirmation after a character joins the library (a starter added, a character created or imported): her name,
	 * **Start a story with <name>** (the New story form with her picked), and Add another. It stays until dismissed or
	 * the page is left. Add another goes to anotherHref when given, else calls onanother.
	 */
	let {
		id,
		name,
		anotherHref,
		onanother,
		ondismiss
	}: { id: number; name: string; anotherHref?: string; onanother?: () => void; ondismiss?: () => void } = $props();
</script>

<Callout tone="success" id="added-callout">
	<div class="added" data-added-character={id}>
		<p class="added-text"><strong>{name}</strong> is in your characters now.</p>
		<div class="added-actions">
			<Button size="sm" href="/stories/new?cast={id}">Start a story with {name}</Button>
			{#if anotherHref}
				<Button size="sm" variant="outline" href={anotherHref}>Add another</Button>
			{:else}
				<Button size="sm" variant="outline" onclick={() => onanother?.()}>Add another</Button>
			{/if}
			{#if ondismiss}
				<button type="button" class="added-close" aria-label="Dismiss" onclick={() => ondismiss?.()}>×</button>
			{/if}
		</div>
	</div>
</Callout>

<style>
	.added {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.6rem 1rem;
	}
	.added-text {
		margin: 0;
		font-size: 0.92rem;
	}
	.added-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}
	.added-close {
		padding: 0 0.35rem;
		border: 0;
		background: none;
		color: var(--muted-foreground);
		font-size: 1.15rem;
		line-height: 1;
		cursor: pointer;
	}
	.added-close:hover,
	.added-close:focus-visible {
		color: var(--foreground);
	}
</style>
