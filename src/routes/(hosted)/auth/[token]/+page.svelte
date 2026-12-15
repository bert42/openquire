<script lang="ts">
	import Callout from '#lib/components/Callout.svelte';
	import Logo from '#lib/components/Logo.svelte';
	import * as Card from '#lib/components/ui/card/index';
	import { Button } from '#lib/components/ui/button/index';
	import type { PageProps } from './$types';

	/**
	 * The page a mailed sign-in link opens: the address it signs into and one button that finishes signing in (the POST
	 * uses the link), with a warning when it switches from another signed-in address. A link that no longer works shows
	 * the expired sentence instead.
	 */
	let { data }: PageProps = $props();
</script>

<svelte:head><title>Sign in · OpenQuire</title></svelte:head>

<div class="signin mx-auto grid max-w-md gap-6 px-4 py-16">
	<p class="flex items-center justify-center gap-2 font-story text-2xl font-semibold text-brand"><Logo />OpenQuire</p>
	<Card.Root size="sm">
		<Card.Header><Card.Title role="heading" aria-level={1}>Sign in</Card.Title></Card.Header>
		<Card.Content>
			{#if data.email}
				<form method="POST" class="grid gap-4">
					<p>Press the button to finish signing in as {data.email}.</p>
					{#if data.switchFrom}
						<Callout tone="warn">You are signed in as {data.switchFrom} now; this will switch accounts.</Callout>
					{/if}
					<Button type="submit">Sign in as {data.email}</Button>
				</form>
			{:else}
				<div class="grid gap-4">
					<Callout tone="warn">That sign-in link has expired or was already used. Ask for a new one.</Callout>
					<Button variant="outline" href="/signin">Ask for a new link</Button>
				</div>
			{/if}
		</Card.Content>
	</Card.Root>
</div>
