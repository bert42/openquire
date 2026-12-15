<script lang="ts">
	import * as Card from '#lib/components/ui/card/index';
	import ModelSettingsForm from '#lib/components/settings/ModelSettingsForm.svelte';
	import ConnectionWarning from '#lib/components/settings/ConnectionWarning.svelte';
	import type { PageProps } from './$types';

	/** The Editor tab: the global editor model, its prompts and the model test. */
	let { data, form }: PageProps = $props();
</script>

<ConnectionWarning connection={data.connectionStatus} />
<Card.Root size="sm" id="editor" data-block="editor" data-guide="models">
	<Card.Header><Card.Title>Editor model</Card.Title></Card.Header>
	<Card.Content>
		<ModelSettingsForm
			role="editor"
			settings={data.editor}
			conns={data.rows.map((c) => ({ id: c.id, name: c.name }))}
			models={data.models}
			warning={data.warning}
			result={form?.scope === 'editor' ? form : null}
			action="?/saveEditor"
			modelsUrl="/settings/models"
		/>
	</Card.Content>
</Card.Root>
