<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import Callout from '#lib/components/Callout.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import type { ModelInfo } from '#lib/server/data';
	import { submitting } from '#lib/client/results.svelte';
	import { draftOfModelSettings, type ModelSettingsDraft, type ModelSettingsResult } from './types';

	type Props = {
		/** Whose settings these are: the labels, the ids and the button follow it. */
		role: 'writer' | 'editor';
		settings: Parameters<typeof draftOfModelSettings>[0];
		conns: { id: number; name: string }[];
		models: ModelInfo[];
		warning: string | null;
		/** The result of the last save of this form (a refusal carries the typed values and the field). */
		result: ModelSettingsResult;
		/** The form action that saves, e.g. `?/saveEditor`. */
		action: string;
		/** The route that lists the models of a connection (`?connection=<id>`). */
		modelsUrl: string;
	};

	/**
	 * The writer's or the editor's model settings form, used on its Settings tab and on a story's Writer or Editor page:
	 * connection, model, temperature, max output tokens, reasoning effort, context length and the role's prompt. The
	 * boxes hold a draft: the saved settings, or after a refused save exactly what was submitted, with the message under
	 * the offending field. Changing the connection reloads the model list from the server; the chosen model stays
	 * selectable even when the new list does not have it.
	 */
	let { role, settings, conns, models: loadedModels, warning, result, action, modelsUrl }: Props = $props();

	const LABELS = {
		writer: { prompt: 'Writer prompt', help: 'Who the writer is. The cast, the point of view and the story notes follow it in every request.', save: 'Save writer' },
		editor: { prompt: 'Editor prompt', help: 'Who the editor is. What it is asked to do is added for each run.', save: 'Save editor' },
	};
	const text = $derived(LABELS[role]);

	const EFFORTS = ['off', 'low', 'medium', 'high'];
	const selectClass = 'dark:bg-input/30 border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive select-native h-9 w-full rounded-md border bg-transparent text-sm outline-none focus-visible:ring-3';

	let draft = $state<ModelSettingsDraft>(untrack(() => draftOfModelSettings(settings)));
	let models = $state<ModelInfo[]>(untrack(() => loadedModels));
	/** Why the model list of the chosen connection is empty (shown as a disabled option), else null. */
	let listWarning = $state<string | null>(null);
	let loadSeq = 0;

	// The saved settings changed (a save went through, or another page was opened): show them.
	$effect(() => {
		const s = settings;
		const m = loadedModels;
		untrack(() => {
			draft = draftOfModelSettings(s);
			models = m;
			listWarning = null;
		});
	});
	// A refused save: show what was submitted.
	$effect(() => {
		const v = result?.values;
		if (v) untrack(() => (draft = { ...v }));
	});

	const errors = $derived<Record<string, string>>(result?.error && result.field ? { [result.field]: result.error } : {});
	const unknownModel = $derived(draft.model !== '' && !models.some((m) => m.id === draft.model));

	/** Loads the models of the connection that was just chosen; a late answer to an earlier choice is dropped. */
	async function connectionChanged(e: Event): Promise<void> {
		const id = (e.currentTarget as HTMLSelectElement).value;
		const seq = ++loadSeq;
		listWarning = null;
		if (id === '') {
			models = [];
			return;
		}
		let next: ModelInfo[] = [];
		let why: string | null = null;
		try {
			const res = await fetch(`${modelsUrl}?connection=${encodeURIComponent(id)}`);
			const body = await res.json();
			if (res.ok) next = body;
			else why = typeof body?.warning === 'string' ? body.warning : 'Could not list the models.';
		} catch {
			why = 'Could not reach OpenQuire to list the models.';
		}
		if (seq !== loadSeq) return;
		models = next;
		listWarning = why;
	}
</script>

<form method="POST" {action} use:enhance={submitting()} class="model-settings-form grid gap-4" novalidate>
	{#if warning}<Callout tone="warn">{warning}</Callout>{/if}
	<ErrorSlot error={result?.error && !result.field ? result.error : null} link={result?.link ?? null} />
	<div class="form-field grid gap-1.5">
		<label for="{role}-connection" class="label text-sm font-medium">Connection</label>
		<select id="{role}-connection" class={selectClass} name="connection_id" bind:value={draft.connection_id} onchange={connectionChanged} aria-invalid={errors.connection_id ? 'true' : undefined} aria-describedby={errors.connection_id ? `${role}-connection-error` : undefined}>
			<option value="">(none)</option>
			{#each conns as k (k.id)}<option value={String(k.id)}>{k.name}</option>{/each}
		</select>
		{#if errors.connection_id}<p class="field-error" id="{role}-connection-error" role="alert">{errors.connection_id}</p>{/if}
	</div>
	<div class="form-field grid gap-1.5">
		<label for="{role}-model" class="label text-sm font-medium">Model</label>
		<select id="{role}-model" class={selectClass} name="model" bind:value={draft.model}>
			<option value="">(choose a model)</option>
			{#if listWarning}<option disabled>{listWarning}</option>{/if}
			{#if unknownModel}<option value={draft.model}>{draft.model}</option>{/if}
			{#each models as m (m.id)}<option value={m.id}>{m.id}</option>{/each}
		</select>
	</div>
	<FormField id="{role}-model-custom" name="model_custom" label="Or type a model id" bind:value={draft.model_custom} placeholder="used instead of the list when filled" />
	<FormField id="{role}-temperature" name="temperature" label="Temperature" bind:value={draft.temperature} inputmode="decimal" help="0 to 2. Lower is steadier, higher is looser." error={errors.temperature} />
	<FormField id="{role}-max-tokens" name="max_tokens" label="Max output tokens" bind:value={draft.max_tokens} inputmode="numeric" error={errors.max_tokens} />
	<div class="form-field grid gap-1.5">
		<span class="label text-sm font-medium" id="{role}-effort-label">Reasoning effort</span>
		<div class="segmented" role="radiogroup" aria-labelledby="{role}-effort-label">
			{#each EFFORTS as e (e)}
				<label><input type="radio" name="reasoning_effort" value={e} bind:group={draft.reasoning_effort} /><span>{e}</span></label>
			{/each}
		</div>
		{#if errors.reasoning_effort}<p class="field-error" role="alert">{errors.reasoning_effort}</p>{/if}
	</div>
	<FormField id="{role}-context" name="context_length" label="Context length (optional)" bind:value={draft.context_length} inputmode="numeric" help="Filled from the connection when it reports one." error={errors.context_length} />
	<FormField id="{role}-prompt" name="prompt" label={text.prompt} bind:value={draft.prompt} multiline rows={8} story help={text.help} error={errors.prompt} />
	<div class="flex items-center gap-3">
		<ActionButton label={text.save} busyLabel="Saving…" />
	</div>
</form>

<style>
	.field-error {
		margin: 0;
		color: var(--save-failed);
		font-size: 0.85rem;
	}
	/* Segmented radio group (reasoning effort): radios stay focusable but are visually the buttons. */
	.segmented {
		display: inline-flex;
		width: fit-content;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--card);
		overflow: hidden;
	}
	.segmented label {
		position: relative;
		padding: 0.35rem 0.9rem;
		font-size: 0.8125rem;
		cursor: pointer;
		user-select: none;
	}
	.segmented label + label {
		border-left: 1px solid var(--border);
	}
	.segmented input {
		position: absolute;
		opacity: 0;
		inset: 0;
		margin: 0;
		cursor: pointer;
	}
	.segmented label:has(input:checked) {
		background: var(--primary);
		color: var(--primary-foreground);
	}
	.segmented label:has(input:focus-visible) {
		outline: 2px solid var(--ring);
		outline-offset: -2px;
	}
</style>
