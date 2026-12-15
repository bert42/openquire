<script lang="ts">
	import Prose from './Prose.svelte';
	import PublicShell from './PublicShell.svelte';

	/**
	 * A legal text (Terms or Privacy notice) in a readable column inside the public frame (logo, nav, footer). html must
	 * come from legalHtml on the server (raw HTML and Markdown in the operator's values is already escaped there).
	 */
	let { html, signedIn, blog = false, contact, repository }: { html: string; signedIn: boolean; blog?: boolean; contact: string; repository: string } = $props();
</script>

<PublicShell {signedIn} {blog} {contact} {repository}>
	<main class="legal mx-auto max-w-3xl px-4 pt-4 pb-16"><Prose {html} /></main>
</PublicShell>
