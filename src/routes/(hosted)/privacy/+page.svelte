<script lang="ts">
	import LegalPage from '#lib/components/hosted/LegalPage.svelte';
	import type { PageProps } from './$types';

	/** The Privacy notice (hosted): the text in a readable column. */
	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Privacy notice · OpenQuire</title>
</svelte:head>

<LegalPage html={data.html} signedIn={data.signedIn} contact={data.contact} repository={data.repository} />
