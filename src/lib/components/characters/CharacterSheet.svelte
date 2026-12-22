<script lang="ts">
	import { untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import AutosaveField from '#lib/components/AutosaveField.svelte';
	import TagEditor from './TagEditor.svelte';
	import CardExport from './CardExport.svelte';
	import type { CharacterDetail } from '#lib/server/data';

	/**
	 * The sheet: autosaving Name, Personality, Looks and Voice; tags; the fixed line; Export card. A saved name reloads
	 * the page data, so the heading, the title and Delete's confirm follow a rename; so do saved Looks, so the picture
	 * maker's button and prompt follow them without a reload.
	 */
	let { character, tags, suggestions }: { character: CharacterDetail; tags: string[]; suggestions: string[] } = $props();
	const url = untrack(() => `/api/characters/${character.id}/autosave`);
</script>

<div class="sheet grid gap-5" data-block="sheet">
	<AutosaveField {url} field="name" value={character.name} label="Name" id="character-name" onsaved={() => invalidateAll()} />
	<AutosaveField {url} field="personality" value={character.personality} label="Personality" multiline story rows={9} id="character-personality" />
	<div class="grid gap-1">
		<AutosaveField {url} field="looks" value={character.looks} label="Looks" multiline story rows={6} id="character-looks" onsaved={() => invalidateAll()} />
		<p class="looks-hint muted">How they look. The writer reads it; a generated picture is made from it.</p>
	</div>
	<AutosaveField {url} field="voice" value={character.voice} label="Voice" multiline story autogrow rows={3} id="character-voice" />
	{#key tags.join('\u0000')}
		<TagEditor id={character.id} tags={tags} {suggestions} />
	{/key}
	<p class="sheet-hint muted">Saved as you type · changes show in every story this character is in</p>
	<CardExport {character} />
</div>

<style>
	.sheet-hint {
		font-size: 0.8rem;
	}
	.looks-hint {
		font-size: 0.8rem;
	}
</style>
