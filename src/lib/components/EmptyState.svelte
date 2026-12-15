<script lang="ts">
	import type { Snippet } from 'svelte';

	/** Placeholder shown where a list or panel has nothing yet: a headline, an optional hint and an optional call to action. */
	let { title, hint, action }: { title: string; hint?: string; action?: Snippet } = $props();
</script>

<div class="empty flex flex-col items-center gap-2 px-4 py-12 text-center">
	<p class="font-story text-lg">{title}</p>
	{#if hint}<p class="text-sm text-muted-foreground">{hint}</p>{/if}
	{@render action?.()}
</div>
