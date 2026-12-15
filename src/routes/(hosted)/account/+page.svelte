<script lang="ts">
	import Callout from '#lib/components/Callout.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import Shell from '#lib/components/Shell.svelte';
	import { Button, buttonVariants } from '#lib/components/ui/button/index';
	import type { PageProps } from './$types';

	/**
	 * The account page (hosted): the signed-in address, Download everything, Sign out, Sign out everywhere and Delete my
	 * account (a button that reveals the confirming form). A suspended account sees the notice instead of Delete.
	 */
	let { data, form }: PageProps = $props();
	let deleting = $state(false);
	const showDelete = $derived(deleting || !!form?.deleteError);
</script>

<svelte:head><title>Account · OpenQuire</title></svelte:head>

<Shell page="Account">
	{#snippet center()}
		<div class="mx-auto grid max-w-2xl gap-4">
			<h1 class="font-story text-2xl font-semibold leading-tight">Account</h1>
			{#if data.suspended}
				<Callout tone="warn">
					This account is suspended. You can still download your data.
					{#if data.contact}If you think this is a mistake, write to <a href="mailto:{data.contact}">{data.contact}</a>.{/if}
				</Callout>
			{/if}
			<p>Signed in as <strong data-account-email>{data.email}</strong>.</p>
			<p class="flex flex-wrap items-center gap-2">
				<a href="/account/download" download data-sveltekit-reload data-testid="download-everything" class={buttonVariants({ variant: 'outline' })}>Download everything</a>
				<span class="muted">(your stories, characters and pictures, as a zip file)</span>
			</p>
			<div class="flex flex-wrap gap-2">
				<form method="POST" action="?/signout"><Button type="submit" variant="outline">Sign out</Button></form>
				<form method="POST" action="?/everywhere"><Button type="submit" variant="outline">Sign out everywhere</Button></form>
			</div>
			<p class="muted">Sign out everywhere ends your sessions in every browser and on every device.</p>
			{#if !data.suspended}
				{#if showDelete}
					<form method="POST" action="?/delete" class="grid gap-3" data-testid="delete-account">
						<p>This deletes your stories, characters, pictures and settings for good. It cannot be undone. Type your email address to confirm.</p>
						<FormField id="delete-email" name="email" label="Email address" required error={form?.deleteError ?? null} />
						<div><Button type="submit" variant="destructive">Delete everything</Button></div>
					</form>
				{:else}
					<div><Button type="button" variant="destructive" onclick={() => (deleting = true)}>Delete my account…</Button></div>
				{/if}
			{/if}
		</div>
	{/snippet}
</Shell>
