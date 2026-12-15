<script lang="ts">
	import Logo from '#lib/components/Logo.svelte';
	import PublicFooter from './PublicFooter.svelte';
	import PublicNav from './PublicNav.svelte';

	/**
	 * A legal text (Terms or Privacy notice) in a readable column: the logo linking to the landing page (or to the
	 * Stories page when signed in) with the sign-in links (or "Open OpenQuire") and the theme toggle, the rendered text and the footer. html must come from legalHtml on the server (raw
	 * HTML and Markdown in the operator's values is already escaped there): this and the Markdown component are the app's
	 * only {@html}.
	 */
	let { html, signedIn, contact, repository }: { html: string; signedIn: boolean; contact: string; repository: string } = $props();
</script>

<div class="legal-page">
	<header class="mx-auto flex max-w-3xl items-center justify-between gap-2 px-4 py-4">
		<a class="flex items-center gap-2 font-story text-lg font-semibold text-brand no-underline sm:text-xl" href={signedIn ? '/' : '/welcome'}><Logo />OpenQuire</a>
		<PublicNav {signedIn} />
	</header>
	<main class="legal mx-auto max-w-3xl px-4 pt-4 pb-16">{@html html}</main>
	<PublicFooter {contact} {repository} />
</div>

<style>
	.legal {
		font-family: var(--font-story);
		font-size: 1.0625rem;
		line-height: 1.7;
		overflow-wrap: break-word;
	}
	.legal :global(h1) {
		font-size: 2rem;
		font-weight: 600;
		line-height: 1.2;
		margin: 0.5rem 0 0.75rem;
	}
	.legal :global(h2) {
		font-size: 1.3rem;
		font-weight: 600;
		line-height: 1.3;
		margin: 2.25rem 0 0.5rem;
	}
	.legal :global(p) {
		margin: 0.75rem 0;
	}
	.legal :global(ul),
	.legal :global(ol) {
		margin: 0.75rem 0;
		padding-left: 1.4rem;
	}
	.legal :global(ul) {
		list-style: disc;
	}
	.legal :global(ol) {
		list-style: decimal;
	}
	.legal :global(li) {
		margin: 0.3rem 0;
	}
	.legal :global(a) {
		color: var(--brand);
		text-underline-offset: 3px;
	}
	.legal :global(code) {
		font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
		font-size: 0.9em;
		background: var(--muted);
		border-radius: 4px;
		padding: 0.1em 0.35em;
	}
	/* A table wider than the screen scrolls sideways instead of squeezing its columns. */
	.legal :global(table) {
		display: block;
		overflow-x: auto;
		max-width: 100%;
		margin: 1.25rem 0;
		border-collapse: collapse;
		font-family: var(--font-ui);
		font-size: 0.9rem;
		line-height: 1.5;
	}
	.legal :global(th),
	.legal :global(td) {
		min-width: 9rem;
		padding: 0.55rem 0.75rem;
		border: 1px solid var(--border);
		text-align: left;
		vertical-align: top;
	}
	.legal :global(th) {
		background: var(--muted);
		font-weight: 600;
	}
</style>
