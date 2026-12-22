<script lang="ts">
	import { exportCard } from '#lib/client/card-export';
	import { Button } from '#lib/components/ui/button/index';

	/**
	 * Export card: downloads the character as a SillyTavern card (the portrait with the sheet inside, or a .json card
	 * when there is no portrait), with a line saying which, and the reason when it fails.
	 */
	let { character }: { character: { id: number; pictureVersion: number } } = $props();

	let busy = $state(false);
	let error = $state<string | null>(null);
	const hint = $derived(
		character.pictureVersion > 0
			? 'A SillyTavern card: the portrait as a PNG with the sheet inside.'
			: 'A SillyTavern card as a .json file. With a portrait it becomes a PNG with the sheet inside.',
	);

	/** Builds and downloads the card. */
	async function run(): Promise<void> {
		if (busy) return;
		busy = true;
		error = null;
		try {
			await exportCard(character.id);
		} catch (e) {
			error = e instanceof Error ? e.message : 'The card could not be made.';
		} finally {
			busy = false;
		}
	}
</script>

<section class="card-export" data-block="card-export">
	<Button type="button" variant="outline" size="sm" disabled={busy} onclick={() => void run()}>{busy ? 'Exporting…' : 'Export card'}</Button>
	<p class="muted card-export-hint">{hint}</p>
	{#if error}<p class="card-export-error" role="alert">{error}</p>{/if}
</section>

<style>
	.card-export {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 0.75rem;
	}
	.card-export-hint {
		font-size: 0.8rem;
	}
	.card-export-error {
		flex-basis: 100%;
		font-size: 0.875rem;
		color: var(--destructive);
	}
</style>
