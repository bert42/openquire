<script lang="ts">
	import Callout from '#lib/components/Callout.svelte';
	import { Button } from '#lib/components/ui/button/index';
	import NotesAction from '#lib/components/notes/NotesAction.svelte';

	type Props = {
		storyId: number;
		/** The chapter just accepted or saved. */
		chapterId: number;
		number: number;
	};

	/**
	 * The offer shown after a chapter is accepted or a rework saved: suggest story-notes updates from that chapter now,
	 * or not. It never starts a run by itself. Not now drops ?offer from the address without a reload.
	 */
	let { storyId, chapterId, number }: Props = $props();

	let dismissed = $state(false);

	/** Drops ?offer from the address in place, keeping the history entry usable. */
	function notNow(e: MouseEvent): void {
		e.preventDefault();
		const url = new URL(window.location.href);
		url.searchParams.delete('offer');
		history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
		dismissed = true;
	}
</script>

{#if !dismissed}
	<Callout tone="info" id="notes-offer">
		<div class="notes-offer">
			<span>Suggest story-notes updates from Chapter {number}?</span>
			<span class="offer-actions">
				<NotesAction {storyId} {chapterId} label="Suggest" variant="primary" />
				<Button variant="outline" size="sm" onclick={notNow}>Not now</Button>
			</span>
		</div>
	</Callout>
{/if}

<style>
	.notes-offer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		flex-wrap: wrap;
	}
	.offer-actions {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}
</style>
