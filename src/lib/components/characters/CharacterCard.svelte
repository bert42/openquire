<script lang="ts">
	import Portrait from './Portrait.svelte';
	import type { CharacterCard } from '#lib/server/data';

	/** One library card: portrait, name, tags and how many stories she is in. The name opens her sheet; a tag filters. */
	let { character }: { character: CharacterCard } = $props();
	const storyLine = $derived(character.stories.length === 0 ? 'not in a story yet' : `in ${character.stories.length} ${character.stories.length === 1 ? 'story' : 'stories'}`);
</script>

<div class="character-card" data-character-id={character.id}>
	<a class="character-open" href="/characters/{character.id}">
		<Portrait id={character.id} name={character.name} version={character.pictureVersion} />
		<span class="character-name font-story">{character.name}</span>
	</a>
	{#if character.tags.length > 0}
		<span class="character-tags">
			{#each character.tags as tag (tag)}<a class="character-tag" href="/characters?tag={encodeURIComponent(tag)}">{tag}</a>{/each}
		</span>
	{/if}
	<span class="character-stories muted">{storyLine}</span>
</div>

<style>
	.character-card {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.45rem;
		padding: 1rem;
		border: 1px solid var(--border);
		border-radius: calc(var(--radius) + 2px);
		background: var(--card);
		text-align: center;
	}
	.character-open {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.4rem;
		color: inherit;
		text-decoration: none;
	}
	.character-open:hover .character-name {
		text-decoration: underline;
	}
	.character-name {
		font-size: 1.1rem;
		font-weight: 600;
	}
	.character-tags {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 0.25rem;
	}
	.character-tag {
		padding: 0.05rem 0.45rem;
		border-radius: 999px;
		background: var(--muted);
		color: var(--muted-foreground);
		font-size: 0.75rem;
		text-decoration: none;
	}
	.character-tag:hover {
		color: var(--foreground);
	}
	.character-stories {
		font-size: 0.8rem;
	}
</style>
