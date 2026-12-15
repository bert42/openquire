<script lang="ts">
	import RequestView from '#lib/components/RequestView.svelte';
	import { toast } from '#lib/client/toast';
	import type { RequestView as View } from '#lib/server/request-view';

	/**
	 * The "what was sent" panel at the foot of a brainstorm answer or a draft card, empty until open() is called (the
	 * card's "what was sent" link). It shows the request of the card's current generation only: a new generation empties it.
	 */
	let { generationId }: { generationId: number } = $props();

	let shown = $state<{ id: number; view: View } | null>(null);

	/**
	 * The "what was sent" link was clicked: loads the request into the panel (a link opened in a new tab or window
	 * goes to the page instead). A failure becomes an error toast with the server's reason, as in the legacy app.
	 * @param e the click
	 */
	export async function open(e: MouseEvent): Promise<void> {
		if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
		e.preventDefault();
		const id = generationId;
		let res: Response | null = null;
		try {
			res = await fetch(`/generations/${id}/request.json`);
			if (res.ok) {
				shown = { id, view: (await res.json()) as View };
				return;
			}
		} catch {
			// no answer, or a body that is not the view: the toast below
		}
		const text = res && !res.ok ? (await res.text().catch(() => '')).trim() : '';
		toast({ message: text || (res && !res.ok ? `The request failed (status ${res.status}).` : 'Something went wrong.'), category: 'error' });
	}
</script>

{#if shown && shown.id === generationId}
	<div class="sent-view"><RequestView view={shown.view} /></div>
{/if}
