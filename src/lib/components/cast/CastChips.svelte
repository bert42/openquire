<script lang="ts">
	import Portrait from '#lib/components/characters/Portrait.svelte';
	import type { CastMember } from '#lib/server/data';

	/**
	 * A story's cast as chips in cast order (portrait dot and name); each opens the cast page on that member. The
	 * selected member's chip is marked current.
	 */
	let { storyId, members, selected = null }: { storyId: number; members: Pick<CastMember, 'characterId' | 'name' | 'pictureVersion'>[]; selected?: number | null } = $props();
</script>

<ul class="cast-chips">
	{#each members as m (m.characterId)}
		<li>
			<a class="cast-chip" href="/stories/{storyId}/cast?member={m.characterId}" aria-current={selected === m.characterId ? 'true' : undefined}>
				<span aria-hidden="true" class="cast-chip-dot"><Portrait id={m.characterId} name={m.name} version={m.pictureVersion} size="xs" /></span>
				<span class="cast-chip-name">{m.name}</span>
			</a>
		</li>
	{/each}
</ul>

<style>
	.cast-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.cast-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0.15rem 0.7rem 0.15rem 0.2rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--card);
		color: inherit;
		font-size: 0.875rem;
		text-decoration: none;
	}
	.cast-chip:hover {
		background: var(--muted);
	}
	.cast-chip[aria-current='true'] {
		border-color: var(--brand);
		background: color-mix(in srgb, var(--brand) 12%, var(--card));
		font-weight: 600;
	}
	.cast-chip-dot {
		display: inline-flex;
	}
</style>
