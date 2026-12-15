<script lang="ts">
	import { untrack } from 'svelte';

	/** Tags as chips: type and press Enter (or comma) to add, × to remove; every change saves at once. */
	let { id, tags: initial, suggestions }: { id: number; tags: string[]; suggestions: string[] } = $props();
	let tags = $state(untrack(() => [...initial]));
	let adding = $state('');
	let error = $state<string | null>(null);
	let busy = $state(false);

	/** Saves the next list; keeps the old one and says why on a refusal or a network error, and frees the editor either way. */
	async function save(next: string[]): Promise<void> {
		busy = true;
		try {
			const res = await fetch(`/api/characters/${id}/autosave`, { method: 'POST', body: new URLSearchParams({ field: 'tags', value: JSON.stringify(next) }) });
			if (!res.ok) {
				error = (await res.text()).trim() || 'Could not save the tags.';
				return;
			}
			error = null;
			tags = next;
		} catch {
			error = 'Could not save the tags.';
		} finally {
			busy = false;
		}
	}

	/** Adds what is typed (comma separated parts allowed). */
	function add(): void {
		const parts = adding
			.split(',')
			.map((t) => t.trim())
			.filter(Boolean);
		if (parts.length === 0) return;
		const next = [...tags];
		for (const p of parts) if (!next.some((t) => t.toLowerCase() === p.toLowerCase())) next.push(p);
		if (next.length > 12) {
			error = 'A character can have 12 tags at most.';
			return;
		}
		if (next.some((t) => t.length > 30)) {
			error = 'A tag can be 30 characters at most.';
			return;
		}
		adding = '';
		void save(next);
	}
</script>

<div class="tag-editor" data-block="tags">
	<span class="text-sm font-medium">Tags</span>
	<div class="tag-list">
		{#each tags as tag (tag)}
			<span class="tag-chip">{tag}<button type="button" aria-label="Remove tag {tag}" onclick={() => save(tags.filter((t) => t !== tag))} disabled={busy}>×</button></span>
		{/each}
	</div>
	<input
		class="tag-input"
		bind:value={adding}
		list="character-tag-suggestions"
		placeholder="Add a tag…"
		aria-label="Add a tag"
		onkeydown={(e) => {
			if (e.key === 'Enter' || e.key === ',') {
				e.preventDefault();
				add();
			}
		}}
		onblur={() => adding.trim() && add()}
	/>
	<datalist id="character-tag-suggestions">
		{#each suggestions as suggestion (suggestion)}<option value={suggestion}></option>{/each}
	</datalist>
	{#if error}<p class="tag-error" role="alert">{error}</p>{/if}
</div>

<style>
	.tag-editor {
		display: grid;
		gap: 0.4rem;
	}
	.tag-list {
		display: flex;
		flex-wrap: wrap;
		gap: 0.3rem;
	}
	.tag-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.2rem;
		padding: 0.1rem 0.35rem 0.1rem 0.55rem;
		border-radius: 999px;
		background: var(--muted);
		font-size: 0.8rem;
	}
	.tag-chip button {
		color: var(--muted-foreground);
		font-size: 0.95rem;
		line-height: 1;
	}
	.tag-input {
		width: 100%;
		padding: 0.4rem 0.6rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--background);
	}
	.tag-error {
		color: var(--save-failed);
		font-size: 0.85rem;
	}
</style>
