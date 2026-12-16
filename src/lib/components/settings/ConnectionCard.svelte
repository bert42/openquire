<script lang="ts">
	import { enhance } from '$app/forms';
	import * as Card from '#lib/components/ui/card/index';
	import { Badge } from '#lib/components/ui/badge/index';
	import { Input } from '#lib/components/ui/input/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import Callout from '#lib/components/Callout.svelte';
	import type { MaskedConnection } from '#lib/server/data';
	import ConnectionForm from './ConnectionForm.svelte';
	import ModelList from './ModelList.svelte';
	import StatusPill from './StatusPill.svelte';
	import type { ConnectionDraft, ModelTest, SettingsForm } from './types';
	import type { ModelInfo } from '#lib/server/llm/client';
	import { connectionScope, testScope } from '#lib/results/scopes';

	/**
	 * One saved connection: name, address, key, the stored status with its message, Test again, Edit (the same fields,
	 * no provider step) and Delete, with Try a model (one short message) folded under the card. The result of the last
	 * test shows under the buttons; the edit form closes after a save, and the card's pill follows the page's reload.
	 * In hosted mode the edit form offers no environment variable for the key.
	 */
	let { row, form, hosted = false }: { row: MaskedConnection; form: SettingsForm; hosted?: boolean } = $props();

	const id = $derived(row.id);
	const keyText = $derived(row.api_key_env ? `env ${row.api_key_env}` : row.maskedKey ? `key: ${row.maskedKey}` : 'key: none');
	/** The typed values of a failed save of this card's form, else the stored ones. */
	const draft = $derived<ConnectionDraft>(
		form?.scope === connectionScope(row.id) && form.draft
			? form.draft
			: { id: row.id, name: row.name, baseUrl: row.base_url, apiKeyEnv: row.api_key_env ?? '', timeoutMs: String(row.timeout_ms), extraHeaders: row.extra_headers }
	);
	const saveError = $derived(form?.scope === connectionScope(row.id) ? (form.error ?? null) : null);

	type Result = { models: ModelInfo[] } | { tested: ModelTest } | { error: string } | null;
	let result = $state<Result>(null);
	let editing = $state(false);

	/** The message and hint of either verdict shape, on one line for the test area. */
	function failureLine(f: { failure?: { message: string; hint: string }; message?: string; hint?: string }): string {
		const message = f.failure?.message ?? f.message ?? '';
		const hint = f.failure?.hint ?? f.hint ?? '';
		return hint ? `${message} ${hint}` : message;
	}

	$effect(() => {
		const f = form;
		if (!f) return;
		if (f.scope === testScope(id)) {
			if (f.error) result = { error: f.error };
			else if (f.verdict) result = f.verdict.status === 'works' ? ('models' in f.verdict ? { models: f.verdict.models } : { models: [] }) : { error: failureLine(f.verdict) };
			else if (f.models) result = { models: f.models };
			else if (f.tested) result = { tested: f.tested };
			else result = null;
		} else if (f.scope === connectionScope(id)) editing = !f.ok;
	});
</script>

<Card.Root size="sm" id="conn-{id}" data-block="conn-{id}" data-conn-id={id}>
	<Card.Header>
		<Card.Title class="flex items-center gap-2">
			{row.name}
			<Badge variant="secondary">{keyText}</Badge>
		</Card.Title>
		<Card.Action>
			<form method="POST" action="?/delete" use:enhance>
				<input type="hidden" name="id" value={id} />
				<ActionButton
					variant="destructive"
					label="Delete"
					busyLabel="Deleting…"
					confirm={`Delete the connection "${row.name}"? Characters using it will need another one.`}
				/>
			</form>
		</Card.Action>
	</Card.Header>
	<Card.Content class="grid gap-3">
		<p class="muted conn-url">{row.base_url}</p>
		<div class="flex flex-wrap items-center gap-2">
			<StatusPill status={row.test_status} testedAt={row.tested_at} modelCount={row.model_count} />
		</div>
		{#if row.test_status === 'failing' && row.test_error}
			<p class="conn-status-error">{row.test_error}</p>
		{/if}
		<div class="flex flex-wrap items-center gap-2">
			<form method="POST" action="?/test" use:enhance>
				<input type="hidden" name="id" value={id} />
				<ActionButton variant="outline" label={row.test_status === null ? 'Test' : 'Test again'} busyLabel="Testing…" />
			</form>
			<details class="conn-try-model">
				<summary class="disclosure cursor-pointer text-sm font-medium">Try a model</summary>
				<form method="POST" action="?/testModel" use:enhance class="mt-2 flex items-center gap-2">
					<input type="hidden" name="id" value={id} />
					<Input name="model" placeholder="model id" aria-label="Model id to test" required />
					<ActionButton variant="outline" label="Test model" busyLabel="Testing…" model />
				</form>
			</details>
		</div>
		<div class="test-result" id="test-{id}" aria-live="polite">
			{#if result && 'error' in result}
				<Callout tone="error">✗ {result.error}</Callout>
			{:else if result && 'models' in result}
				<div class="test-ok grid gap-2">
					<Callout tone="success">✓ {result.models.length} models</Callout>
					{#if result.models.length > 0}<ModelList models={result.models} />{/if}
				</div>
			{:else if result}
				<Callout tone="success">
					✓ {result.tested.ms} ms · {result.tested.promptTokens ?? '?'}+{result.tested.completionTokens ?? '?'} tokens · reply: {result.tested.content}
				</Callout>
			{/if}
		</div>
		<details class="conn-edit" bind:open={editing}>
			<summary class="disclosure cursor-pointer text-sm font-medium">Edit</summary>
			<div class="pt-3">
				<ConnectionForm {draft} {row} mode="edit" error={saveError} {hosted} />
			</div>
		</details>
	</Card.Content>
</Card.Root>

<style>
	.conn-url {
		font-size: 0.8rem;
		overflow-wrap: anywhere;
	}
	.conn-status-error {
		white-space: pre-line;
		font-size: 0.85rem;
		color: var(--destructive, #b3261e);
	}
	.test-result:empty {
		display: none;
	}
</style>
