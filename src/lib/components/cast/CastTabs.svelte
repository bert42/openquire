<script lang="ts">
	type Props = {
		storyId: number;
		current: 'cast' | 'writer' | 'editor';
	};

	/**
	 * The small row of three link-tabs at the top of the Cast, Writer and Editor pages: links between the existing
	 * routes, the current one marked with aria-current="page".
	 */
	let { storyId, current }: Props = $props();

	const tabs = $derived([
		{ key: 'cast', label: 'Cast', href: `/stories/${storyId}/cast` },
		{ key: 'writer', label: 'Writer', href: `/stories/${storyId}/writer` },
		{ key: 'editor', label: 'Editor', href: `/stories/${storyId}/editor` }
	] as const);
</script>

<nav class="cast-tabs flex items-center gap-1 border-b border-border pb-2 text-sm" data-cast-tabs aria-label="Cast pages">
	{#each tabs as tab (tab.key)}
		<a class="cast-tab" href={tab.href} aria-current={current === tab.key ? 'page' : undefined}>{tab.label}</a>
	{/each}
</nav>

<style>
	.cast-tab {
		padding: 0.25rem 0.75rem;
		border-radius: var(--radius);
		color: var(--muted-foreground);
		text-decoration: none;
	}
	.cast-tab:hover {
		color: var(--foreground);
		background: var(--muted);
	}
	.cast-tab[aria-current='page'] {
		color: var(--foreground);
		background: var(--muted);
		font-weight: 600;
	}
</style>
