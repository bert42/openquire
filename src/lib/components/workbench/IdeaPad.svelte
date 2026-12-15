<script lang="ts">
	import { untrack } from 'svelte';
	import * as Card from '#lib/components/ui/card/index';
	import { Badge } from '#lib/components/ui/badge/index';
	import AutosaveField from '#lib/components/AutosaveField.svelte';

	type Props = { storyId: number; pad: string; onsaved?: () => void };

	/** The idea pad in the right column: private notes, never sent to the model, autosaved. */
	let { storyId, pad, onsaved }: Props = $props();

	let text = $state(untrack(() => pad));
	// The server's copy (e.g. after "save selection to pad"): AutosaveField keeps unsaved typing over it.
	$effect(() => {
		text = pad;
	});
</script>

<Card.Root size="sm" id="idea-pad-box">
	<Card.Header>
		<Card.Title class="flex items-center gap-2"><span aria-hidden="true">💡</span>Idea pad <Badge variant="secondary">private · never sent</Badge></Card.Title>
	</Card.Header>
	<Card.Content>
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
	</Card.Content>
</Card.Root>
