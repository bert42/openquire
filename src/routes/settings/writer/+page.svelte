<script lang="ts">
	import * as Card from '#lib/components/ui/card/index';
	import ModelSettingsForm from '#lib/components/settings/ModelSettingsForm.svelte';
	import ConnectionWarning from '#lib/components/settings/ConnectionWarning.svelte';
	import { trialNotice } from '#lib/client/trial';
	import type { PageProps } from './$types';

	/** The Writer tab: the global writer model and its prompt; a story follows it unless it has its own. */
	let { data, form }: PageProps = $props();
</script>

<ConnectionWarning connection={data.connectionStatus} />
{#if data.trial?.active}
	<p class="trial-notice" data-testid="trial-notice">{trialNotice(data.trial)} <a href="/settings/connections">Add a connection</a></p>
{/if}
<Card.Root size="sm" id="writer" data-block="writer" data-guide="models">
	<Card.Header><Card.Title>Writer model</Card.Title></Card.Header>
	<Card.Content>
		<ModelSettingsForm
			role="writer"
			settings={data.writer}
			conns={data.rows.map((c) => ({ id: c.id, name: c.name }))}
			models={data.models}
			warning={data.warning}
			result={form?.scope === 'writer' ? form : null}
			action="?/saveWriter"
			modelsUrl="/settings/models"
		/>
	</Card.Content>
</Card.Root>

<style>
	.trial-notice {
		padding: 0.45rem 0.7rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: color-mix(in srgb, var(--brand) 8%, transparent);
		font-size: 0.875rem;
	}
	.trial-notice a {
		color: var(--brand);
		text-decoration: underline;
	}
</style>
