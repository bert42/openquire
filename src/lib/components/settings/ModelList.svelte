<script lang="ts">
	import { Input } from '#lib/components/ui/input/index';
	import type { ModelInfo } from '#lib/server/data';

	/** The models a connection test found, narrowed by a filter box (case-insensitive substring of the id). */
	let { models }: { models: ModelInfo[] } = $props();

	let filter = $state('');
	const shown = $derived(models.filter((m) => m.id.toLowerCase().includes(filter.trim().toLowerCase())));
</script>

<div class="grid gap-2">
	<Input type="search" class="model-filter" placeholder="Filter models" aria-label="Filter models" bind:value={filter} />
	<ul class="models-list">
		{#each shown as m (m.id)}
			<li><code>{m.id}</code> <span class="muted">{m.contextLength ?? '?'}</span></li>
		{/each}
	</ul>
</div>

<style>
	.models-list {
		margin: 0;
		padding: 0.25rem 0;
		list-style: none;
		max-height: 14rem;
		overflow: auto;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		font-size: 0.8125rem;
	}
	.models-list li {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
		padding: 0.2rem 0.75rem;
	}
</style>
