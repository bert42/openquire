<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import * as Card from '#lib/components/ui/card/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AutosaveField from '#lib/components/AutosaveField.svelte';

	type Props = {
		card: { id: number; number: number; title: string; beats: string };
		/** The first and the last planned card: Move up and Move down have nowhere to go. */
		first?: boolean;
		last?: boolean;
		/** Applies the result of the card's actions on the page (its refusal, the re-read). */
		submit: SubmitFunction;
		/** Told when the writer focuses or clicks in the card: it becomes the target of the directions' "+". */
		onfocus?: (id: number) => void;
		/** The title and beats cannot be typed in: an add or a removal is changing the stored beats (see the Plan page). */
		locked?: boolean;
	};

	/**
	 * One planned chapter card: its number, autosaving title and beats, Use in guide (which leaves for the Workspace),
	 * Move up, Move down and Delete (asked first). The stored title and beats are taken whenever the server sends
	 * different ones (an add from a direction changes the beats); typing not yet saved is kept by the field. While
	 * locked the boxes are read-only, so nothing typed can be newer than the beats the server is about to send.
	 */
	let { card, first = false, last = false, submit, onfocus, locked = false }: Props = $props();

	let titleField = $state<AutosaveField | null>(null);
	let beatsField = $state<AutosaveField | null>(null);

	/**
	 * Saves what is typed in the title and the beats now; resolves true once the server holds both.
	 */
	export async function flush(): Promise<boolean> {
		const saved = await Promise.all([titleField?.flush() ?? true, beatsField?.flush() ?? true]);
		return saved.every(Boolean);
	}

	const url = $derived(`/api/plan-chapters/${card.id}/autosave`);
	let title = $state(untrack(() => card.title));
	let beats = $state(untrack(() => card.beats));
	let cardOf = untrack(() => card.id);
	let sentTitle = untrack(() => card.title);
	let sentBeats = untrack(() => card.beats);
	$effect.pre(() => {
		const { id, title: nextTitle, beats: nextBeats } = card;
		untrack(() => {
			if (id !== cardOf) {
				cardOf = id;
				sentTitle = nextTitle;
				sentBeats = nextBeats;
				title = nextTitle;
				beats = nextBeats;
				return;
			}
			if (nextTitle !== sentTitle) {
				sentTitle = nextTitle;
				title = nextTitle;
			}
			if (nextBeats !== sentBeats) {
				sentBeats = nextBeats;
				beats = nextBeats;
			}
		});
	});
</script>

<Card.Root size="sm" data-planned={card.id} class="planned-card" onfocusin={() => onfocus?.(card.id)} onpointerdown={() => onfocus?.(card.id)}>
	<Card.Header>
		<Card.Title>Chapter {card.number}</Card.Title>
	</Card.Header>
	<Card.Content class="grid gap-3">
		<AutosaveField bind:this={titleField} {url} field="title" bind:value={title} label="Title" id="plan-title-{card.id}" readonly={locked} />
		<AutosaveField bind:this={beatsField} {url} field="beats" bind:value={beats} label="Beats (one per line)" id="plan-beats-{card.id}" multiline story autogrow rows={3} readonly={locked} />
		<div class="card-actions">
			<form method="POST" action="?/useInGuide" use:enhance={submit}>
				<input type="hidden" name="id" value={card.id} />
				<ActionButton label="Use in guide" busyLabel="Using…" variant="outline" size="sm" />
			</form>
			<form method="POST" action="?/moveChapter" use:enhance={submit}>
				<input type="hidden" name="id" value={card.id} />
				<input type="hidden" name="dir" value="up" />
				<ActionButton label="Move up" busyLabel="Moving…" variant="ghost" size="sm" disabled={first} />
			</form>
			<form method="POST" action="?/moveChapter" use:enhance={submit}>
				<input type="hidden" name="id" value={card.id} />
				<input type="hidden" name="dir" value="down" />
				<ActionButton label="Move down" busyLabel="Moving…" variant="ghost" size="sm" disabled={last} />
			</form>
			<form method="POST" action="?/removeChapter" use:enhance={submit}>
				<input type="hidden" name="id" value={card.id} />
				<ActionButton label="Delete" busyLabel="Deleting…" variant="ghost" size="sm" confirm="Delete this planned chapter?" confirmLabel="Delete" />
			</form>
		</div>
	</Card.Content>
</Card.Root>

<style>
	.card-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
</style>
