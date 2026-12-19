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
			{#if page.status === 404 && (page.error?.message ?? 'Not Found') === 'Not Found'}
				<h1 class="font-story text-2xl font-semibold">Page not found</h1>
				<p class="mt-2 text-muted-foreground" data-not-found>Nothing lives at this address. It may be mistyped, or what it pointed to was deleted.</p>			{:else}
				<Callout tone="error">Something went wrong: {page.error?.message ?? 'Unknown error'}</Callout>
			{/if}
		</div>
	{/snippet}
</Shell>
