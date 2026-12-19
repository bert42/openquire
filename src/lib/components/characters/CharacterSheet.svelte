<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import AutosaveField from '#lib/components/AutosaveField.svelte';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import TagEditor from './TagEditor.svelte';
	import type { CharacterDetail } from '#lib/server/data';

	/**
	 * The sheet: autosaving Name, Personality, Looks and Voice; tags; the fixed line and Delete (with its confirm). A saved
	 * name reloads the page data, so the heading, the title and Delete's confirm follow a rename; so do saved Looks, so
	 * the picture maker's button and prompt follow them without a reload.
	 */
	let { character, tags, suggestions }: { character: CharacterDetail; tags: string[]; suggestions: string[] } = $props();
	const url = untrack(() => `/api/characters/${character.id}/autosave`);
	const confirm = $derived(
		character.stories.length === 0
			? `Delete ${character.name}?`
			: `Delete ${character.name}? In: ${character.stories.map((s) => s.title).join(', ')}. The character is removed from those stories; chapters already written stay as they are.`,
	);
</script>

<div class="sheet grid gap-5" data-block="sheet">
	<AutosaveField {url} field="name" value={character.name} label="Name" id="character-name" onsaved={() => invalidateAll()} />
	<AutosaveField {url} field="personality" value={character.personality} label="Personality" multiline story rows={9} id="character-personality" />
	<div class="grid gap-1">
		<AutosaveField {url} field="looks" value={character.looks} label="Looks" multiline story rows={6} id="character-looks" onsaved={() => invalidateAll()} />
		<p class="looks-hint muted">How they look. The writer reads it; a generated picture is made from it.</p>
	</div>
	<AutosaveField {url} field="voice" value={character.voice} label="Voice" id="character-voice" />
	{#key tags.join('\u0000')}
		<TagEditor id={character.id} tags={tags} {suggestions} />
	{/key}
	<p class="sheet-hint muted">Saved as you type · changes show in every story this character is in</p>
</div>
<form method="POST" action="?/delete" use:enhance class="delete-character">
	<ActionButton variant="destructive" label="Delete character" busyLabel="Deleting…" {confirm} />
</form>

<style>
	.delete-character {
		margin-top: 1rem;
	}
	.sheet-hint {
		font-size: 0.8rem;
	}
	.looks-hint {
		font-size: 0.8rem;
	}
</style>
