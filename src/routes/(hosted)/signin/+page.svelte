<script lang="ts">
	import Callout from '#lib/components/Callout.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import Logo from '#lib/components/Logo.svelte';
	import PublicFooter from '#lib/components/hosted/PublicFooter.svelte';
	import * as Card from '#lib/components/ui/card/index';
	import { Button } from '#lib/components/ui/button/index';
	import type { PageProps } from './$types';

	/**
	 * Sign in (hosted): one email field and, when configured, the Turnstile check. After sending it says where the link
	 * went; a link that no longer works brings the visitor back here with the expired sentence.
	 */
	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Sign in · OpenQuire</title>
	{#if data.sitekey}<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>{/if}
</svelte:head>

<div class="signin mx-auto grid max-w-md gap-6 px-4 py-16">
	<p class="flex items-center justify-center gap-2 font-story text-2xl font-semibold text-brand"><Logo />OpenQuire</p>
	<Card.Root size="sm">
		<Card.Header><Card.Title role="heading" aria-level={1}>Sign in or create an account</Card.Title>
			<p class="text-sm text-muted-foreground">Enter your email address. We send you a link; if you are new, it creates your account.</p>
		</Card.Header>
		<Card.Content>
			{#if form && 'sent' in form}
				<Callout tone="success">Check your inbox. We sent a sign-in link to {form.sent}. It works once and for 20 minutes.</Callout>
			{:else}
				<form method="POST" class="grid gap-4">
					{#if data.expired && !form}
						<Callout tone="warn">That sign-in link has expired or was already used. Ask for a new one.</Callout>
					{/if}
					{#if data.newAccounts && !form}
						<Callout tone="warn">{data.newAccounts}</Callout>
					{/if}
					{#if data.deleted && !form}
						<Callout tone="info">{data.deleted}</Callout>
					{/if}
					<FormField id="signin-email" name="email" label="Email address" value={form?.email ?? ''} required error={form?.error ?? null} />
					{#if data.sitekey}<div class="cf-turnstile" data-sitekey={data.sitekey}></div>{/if}
					<Button type="submit">Send me a sign-in link</Button>
					<p class="agreement text-sm text-muted-foreground">
						By signing in you confirm that you are 18 or older and agree to the <a href="/terms">Terms</a> and the <a href="/privacy">Privacy</a> notice.
					</p>
				</form>
			{/if}
		</Card.Content>
	</Card.Root>
</div>
<PublicFooter contact={data.contact} repository={data.repository} blog={data.blog} />

<style>
	.agreement a {
		color: var(--brand);
		text-underline-offset: 3px;
	}
</style>
