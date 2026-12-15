<script lang="ts">
	import Shell from '#lib/components/Shell.svelte';
	import RequestView from '#lib/components/RequestView.svelte';
	import { Button } from '#lib/components/ui/button/index';
	import type { PageProps } from './$types';

	/** "What was sent" on its own page (a link opened in a new tab, or typed in). */
	let { data }: PageProps = $props();
</script>

<svelte:head><title>What was sent · OpenQuire</title></svelte:head>

<Shell page="What was sent">
	{#snippet left()}<Button variant="outline" size="sm" class="w-full" href="/">← Stories</Button>{/snippet}
	{#snippet center()}<RequestView view={data} />{/snippet}
</Shell>
