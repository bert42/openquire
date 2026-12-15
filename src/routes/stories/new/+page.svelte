<script lang="ts">
	import Shell from '#lib/components/Shell.svelte';
	import NewStoryCard from '#lib/components/stories/NewStoryCard.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head><title>New story · OpenQuire</title></svelte:head>

<Shell section="stories" page="New story">
	{#snippet center()}<NewStoryCard title="New story" {form} library={data.library} preselected={data.preselected} />{/snippet}
</Shell>
