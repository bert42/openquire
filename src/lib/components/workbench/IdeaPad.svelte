<script lang="ts">
	import { untrack } from 'svelte';
	import * as Card from '#lib/components/ui/card/index';
	import { Badge } from '#lib/components/ui/badge/index';
	import AutosaveField from '#lib/components/AutosaveField.svelte';

	type Props = { storyId: number; pad: string; onsaved?: () => void; bare?: boolean };

	/**
	 * The idea pad: private notes, never sent to the model, autosaved. In a Card by default; `bare` gives a small heading
	 * ("Loose ideas") and the pad with no frame, for the story page's right panel.
	 */
	let { storyId, pad, onsaved, bare = false }: Props = $props();

	let text = $state(untrack(() => pad));
	// The server's copy (e.g. after "save selection to pad"): AutosaveField keeps unsaved typing over it.
	$effect(() => {
		text = pad;
	});
</script>

{#snippet field()}
	<AutosaveField
		url="/api/stories/{storyId}/autosave"
		field="idea_pad"
		bind:value={text}
		id="idea-pad"
		multiline
		story
		autogrow
		rows={10}
		aria-label="Idea pad (private, never sent)"
		{onsaved}
	/>
{/snippet}

{#if bare}
	<section class="bare" id="idea-pad-box">
		<h2 class="bare-title">Loose ideas <Badge variant="secondary">private · never sent</Badge></h2>
		{@render field()}
	</section>
{:else}
	<Card.Root size="sm" id="idea-pad-box">
		<Card.Header>
			<Card.Title class="flex items-center gap-2"><span aria-hidden="true">💡</span>Idea pad <Badge variant="secondary">private · never sent</Badge></Card.Title>
		</Card.Header>
		<Card.Content>{@render field()}</Card.Content>
	</Card.Root>
{/if}

<style>
	.bare {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}
	.bare-title {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-size: 0.875rem;
		font-weight: 600;
	}
</style>
