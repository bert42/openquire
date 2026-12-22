<script lang="ts">
	import { untrack } from 'svelte';
	import * as Card from '#lib/components/ui/card/index';
	import AutosaveField from '#lib/components/AutosaveField.svelte';
	import { BANNED_MAX, parseBanned } from '#lib/text/banned';

	/**
	 * The Banned phrases card of a story's Writer page: an autosaving box, one word or phrase per line. The writer is
	 * told never to use them, and a draft marks the ones it used anyway.
	 */
	let { storyId, value }: { storyId: number; value: string } = $props();

	let text = $state(untrack(() => value));
	// The server's copy: AutosaveField keeps unsaved typing over it.
	$effect(() => {
		text = value;
	});
	const count = $derived(parseBanned(text).length);
</script>

<Card.Root size="sm" id="banned-phrases" data-block="banned-phrases">
	<Card.Header><Card.Title>Banned phrases</Card.Title></Card.Header>
	<Card.Content class="grid gap-3">
		<AutosaveField
			url="/api/stories/{storyId}/autosave"
			field="banned_phrases"
			bind:value={text}
			label="One word or phrase per line"
			id="banned-phrases-box"
			multiline
			rows={6}
			placeholder={'barely above a whisper\nshivers down her spine'}
		/>
		<p class="muted help">
			The writer is told never to use these when it writes or rewrites a chapter. Models mostly obey, not always: a draft marks the ones that slipped through and says how
			many it found. Upper and lower case count as the same, and only whole words match.
		</p>
		<p class="count" data-banned-count>{count === 0 ? 'No banned phrases.' : count === 1 ? '1 banned phrase.' : `${count} banned phrases.`} <span class="muted">Up to {BANNED_MAX}.</span></p>
	</Card.Content>
</Card.Root>

<style>
	.help,
	.count {
		margin: 0;
	}
	.count {
		font-weight: 500;
	}
	.count .muted {
		font-weight: 400;
	}
</style>
