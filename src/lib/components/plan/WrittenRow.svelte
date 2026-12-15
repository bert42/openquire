<script lang="ts">
	type Props = {
		chapterId: number;
		number: number;
		/** The written chapter's own title. */
		title: string;
		/** The planned title and beats that led to it, when it was written from a card. */
		planned: { title: string; beats: string[] } | null;
	};

	/**
	 * One written chapter in the outline: its number and title, linking to the chapter. When it was written from a
	 * planned card, the row opens onto that card's title and beats.
	 */
	let { chapterId, number, title, planned }: Props = $props();
</script>

{#if planned}
	<details class="written-row" data-written={chapterId}>
		<summary><span class="mark" aria-hidden="true">✓</span> <a href="/chapters/{chapterId}">{title.trim() === '' ? `Chapter ${number}` : title}</a> <span class="muted">· as planned</span></summary>
		{#if planned.title.trim() !== ''}<p class="written-title">{planned.title}</p>{/if}
		{#if planned.beats.length > 0}
			<ul class="written-beats">
				{#each planned.beats as beat, i (i)}<li>{beat}</li>{/each}
			</ul>
		{/if}
	</details>
{:else}
	<div class="written-row" data-written={chapterId}><span class="mark" aria-hidden="true">✓</span> <a href="/chapters/{chapterId}">{title.trim() === '' ? `Chapter ${number}` : title}</a></div>
{/if}

<style>
	.written-row {
		padding: 0.4rem 0.6rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		color: var(--muted-foreground);
		font-size: 0.9rem;
	}
	.written-row summary {
		cursor: pointer;
	}
	.mark {
		color: var(--save-saved);
	}
	.written-title {
		margin: 0.4rem 0 0.2rem;
		font-weight: 600;
	}
	.written-beats {
		margin: 0.2rem 0 0;
		padding-left: 1.1rem;
	}
</style>
