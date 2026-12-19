<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import * as Card from '#lib/components/ui/card/index';
	import { Button } from '#lib/components/ui/button/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import Callout from '#lib/components/Callout.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import { draftOfPictureSettings, type PictureSettingsDraft } from '#lib/components/settings/types';
	import type { ModelInfo } from '#lib/server/data';
	import { submitting } from '#lib/client/results.svelte';
	import type { PageProps } from './$types';

	/** The pictures tab: the connection, model, size and style that make a character's portraits, and the style of story pictures. */
	let { data, form }: PageProps = $props();

	const SIZES = ['1024x1024', '1024x1536', '1536x1024'];
	const selectClass = 'dark:bg-input/30 border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive select-native h-9 w-full rounded-md border bg-transparent text-sm outline-none focus-visible:ring-3';

	const result = $derived(form?.scope === 'pictures' ? form : null);
	let draft = $state<PictureSettingsDraft>(untrack(() => draftOfPictureSettings(data.settings)));
	let models = $state<ModelInfo[]>(untrack(() => data.models));
	/** Why the model list of the chosen connection is empty (shown as a disabled option), else null. */
	let listWarning = $state<string | null>(null);
	let loadSeq = 0;

	// The saved settings changed (a save went through), or a refused save came back: show its values.
	$effect(() => {
		const s = data.settings;
		const m = data.models;
		const v = result?.values;
		untrack(() => {
			draft = v ? { ...v } : draftOfPictureSettings(s);
			models = m;
			listWarning = null;
		});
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
			const res = await fetch(`/settings/models?connection=${encodeURIComponent(id)}`);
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

<svelte:head><title>Settings · Pictures</title></svelte:head>

<Card.Root size="sm" id="pictures" data-block="pictures">
	<Card.Header><Card.Title>Pictures</Card.Title></Card.Header>
	<Card.Content>
		<form method="POST" action="?/savePictures" use:enhance={submitting()} class="grid gap-4" novalidate>
			{#if data.warning}<Callout tone="warn">{data.warning}</Callout>{/if}
			<ErrorSlot error={result?.error && !result.field ? result.error : null} link={result?.link ?? null} />
			<div class="form-field grid gap-1.5">
				<label for="pictures-connection" class="label text-sm font-medium">Connection</label>
				<select
					id="pictures-connection"
					class={selectClass}
					name="connection_id"
					bind:value={draft.connection_id}
					onchange={connectionChanged}
					aria-invalid={errors.connection_id ? 'true' : undefined}
					aria-describedby={errors.connection_id ? 'pictures-connection-error' : undefined}
				>
					<option value="">(none)</option>
					{#each data.rows as k (k.id)}<option value={String(k.id)}>{k.name}</option>{/each}
				</select>
				{#if errors.connection_id}<p class="field-error" id="pictures-connection-error" role="alert">{errors.connection_id}</p>{/if}
			</div>
			<div class="form-field grid gap-1.5">
				<label for="pictures-model" class="label text-sm font-medium">Model</label>
				<select id="pictures-model" class={selectClass} name="model" bind:value={draft.model}>
					<option value="">(choose a model)</option>
					{#if listWarning}<option disabled>{listWarning}</option>{/if}
					{#if unknownModel}<option value={draft.model}>{draft.model}</option>{/if}
					{#each models as m (m.id)}<option value={m.id}>{m.id}</option>{/each}
				</select>
			</div>
			<FormField id="pictures-model-custom" name="model_custom" label="Or type a model id" bind:value={draft.model_custom} placeholder="used instead of the list when filled" />
			<div class="form-field grid gap-1.5">
				<label for="pictures-size" class="label text-sm font-medium">Size</label>
				<select id="pictures-size" class={selectClass} name="size" bind:value={draft.size} aria-invalid={errors.size ? 'true' : undefined} aria-describedby={errors.size ? 'pictures-size-error' : undefined}>
					{#each SIZES as size (size)}<option value={size}>{size}</option>{/each}
				</select>
				{#if errors.size}<p class="field-error" id="pictures-size-error" role="alert">{errors.size}</p>{/if}
			</div>
			<FormField id="pictures-style" name="style" label="Style" bind:value={draft.style} multiline rows={7} help="Added after the character's Looks for every picture." error={errors.style ?? null} />
			<div class="grid gap-2">
				<FormField id="pictures-scene-style" name="sceneStyle" label="Style for story pictures" bind:value={draft.sceneStyle} multiline rows={7} help="Added after the scene the co-author writes for a story picture. Story pictures are always wide (1536x1024); the size above is for portraits." error={errors.sceneStyle ?? null} />
				<div><Button variant="ghost" size="sm" type="button" onclick={() => (draft.sceneStyle = data.defaultSceneStyle)}>Reset to default</Button></div>
			</div>
			<div class="flex flex-wrap items-center gap-3">
				<ActionButton label="Save pictures" busyLabel="Saving…" />
				<Button variant="outline" type="button" onclick={() => (draft.style = data.defaultStyle)}>Reset to the default</Button>
			</div>
			<p class="muted text-sm">Pictures need a service that offers the OpenAI images endpoint (<code>/images/generations</code>). Many chat providers and local models do not.</p>
		</form>
	</Card.Content>
</Card.Root>

<style>
	.field-error {
		margin: 0;
		color: var(--save-failed);
		font-size: 0.85rem;
	}
</style>
