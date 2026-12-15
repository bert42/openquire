<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import * as Card from '#lib/components/ui/card/index';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import ConnectionCard from '#lib/components/settings/ConnectionCard.svelte';
	import ConnectionForm from '#lib/components/settings/ConnectionForm.svelte';
	import { BLANK_DRAFT } from '#lib/components/settings/types';
	import { toast } from '#lib/client/toast';
	import type { PageProps } from './$types';

	/** The Connections tab: saved connections as cards (each with status and tests), then the add form. */
	let { data, form }: PageProps = $props();

	const addDraft = $derived(form?.scope === 'new' && form.draft ? form.draft : BLANK_DRAFT);
	const addError = $derived(form?.scope === 'new' ? (form.error ?? null) : null);

	// An old link to /settings#editor lands here first; send it on to the Editor tab without leaving a stray entry.
	onMount(() => {
		if (location.hash === '#editor') void goto('/settings/editor', { replaceState: true });
	});

	// A deleted card is gone before its own button could show the toast, so the page shows it.
	$effect(() => {
		const notice = form?.notice;
		if (notice) untrack(() => toast(notice));
	});
</script>

{#if data.rows.length === 0}
	<EmptyState title="No connections yet" hint="Add one below to pick a model for your co-author." />
{/if}
{#each data.rows as row (row.id)}
	<ConnectionCard {row} {form} hosted={data.hosted} />
{/each}
<Card.Root size="sm" id="add-connection" data-block="new" data-guide="connection">
	<Card.Header><Card.Title>Add connection</Card.Title></Card.Header>
	<Card.Content>
		{#key data.rows.length}<ConnectionForm draft={addDraft} error={addError} names={data.rows.map((r) => r.name)} hosted={data.hosted} />{/key}
	</Card.Content>
</Card.Root>
