<script lang="ts">
	import { enhance } from '$app/forms';
	import Portrait from '#lib/components/characters/Portrait.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';

	type Candidate = { id: number; name: string; pictureVersion: number };

	/**
	 * Add from library: the owner's characters not yet in the cast as chips (a click adds her, posting `?/add`), and
	 * "New character": a name, created in the library and added (`?/create`). error is a refusal to show under it; name
	 * is the name New character was refused with, kept in its box.
	 */
	let { candidates, error = null, name = '' }: { candidates: Candidate[]; error?: string | null; name?: string } = $props();
</script>

<div class="cast-picker grid gap-3" data-block="cast-picker">
	{#if candidates.length === 0}
		<p class="muted text-sm">Everyone in your library is in this story already.</p>
	{:else}
		<form method="POST" action="?/add" use:enhance class="picker-chips">
			{#each candidates as c (c.id)}
				<button type="submit" name="characterId" value={c.id} class="picker-chip" aria-label={c.name}>
					<span aria-hidden="true" class="picker-dot"><Portrait id={c.id} name={c.name} version={c.pictureVersion} size="xs" /></span>
					<span aria-hidden="true">{c.name}</span>
				</button>
			{/each}
		</form>
	{/if}
	<form method="POST" action="?/create" use:enhance class="picker-new">
		<input name="name" value={name} class="picker-name" placeholder="New character" aria-label="New character name" required />
		<button type="submit" class="picker-create">Create and add</button>
	</form>
	<ErrorSlot {error} />
</div>

<style>
	.cast-picker {
		padding: 0.75rem;
		border: 1px dashed var(--border);
		border-radius: var(--radius);
	}
	.picker-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
	}
	.picker-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0.15rem 0.7rem 0.15rem 0.2rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--card);
		font-size: 0.875rem;
		cursor: pointer;
	}
	.picker-chip:hover,
	.picker-chip:focus-visible {
		border-color: var(--brand);
	}
	.picker-dot {
		display: inline-flex;
	}
	.picker-new {
		display: flex;
		gap: 0.35rem;
	}
	.picker-name {
		min-width: 0;
		flex: 1;
		padding: 0.35rem 0.55rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--background);
		font-size: 0.875rem;
	}
	.picker-create {
		padding: 0.35rem 0.7rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--card);
		font-size: 0.875rem;
		font-weight: 600;
	}
</style>
