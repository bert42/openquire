<script lang="ts">
	import LegalPage from '#lib/components/hosted/LegalPage.svelte';
	import type { PageProps } from './$types';

	/** The Terms of use (hosted): the text in a readable column. */
	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Terms of use · OpenQuire</title>
	<link rel="canonical" href="{data.origin}/terms" />
</svelte:head>

<LegalPage html={data.html} signedIn={data.signedIn} blog={data.blog} contact={data.contact} repository={data.repository} />
