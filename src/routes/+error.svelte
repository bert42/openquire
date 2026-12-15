<script lang="ts">
	import { page } from '$app/state';
	import Shell from '#lib/components/Shell.svelte';
	import Callout from '#lib/components/Callout.svelte';
	import { Button } from '#lib/components/ui/button/index';
</script>

<svelte:head><title>Error · OpenQuire</title></svelte:head>

<Shell page="Error">
	{#snippet left()}
		<Button variant="outline" size="sm" class="w-full" href="/">← Stories</Button>
	{/snippet}
	{#snippet center()}
		<div class="mx-auto max-w-2xl">
			<Callout tone="error">Something went wrong: {page.error?.message ?? 'Unknown error'}</Callout>
		</div>
	{/snippet}
</Shell>
