<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Input } from '#lib/components/ui/input/index';
	import { Textarea } from '#lib/components/ui/textarea/index';
	import { cn } from '#lib/utils';

	type Props = {
		id: string;
		name: string;
		label: string;
		value?: string;
		multiline?: boolean;
		rows?: number;
		story?: boolean;
		type?: 'text' | 'file';
		placeholder?: string;
		required?: boolean;
		inputmode?: 'numeric' | 'decimal';
		accept?: string;
		/** File inputs: allow choosing several files. */
		multiple?: boolean;
		help?: string;
		error?: string | null;
	};

	/**
	 * A labelled form control for a plain form (not an autosaving one): a one-line input, a textarea or a file input,
	 * with optional help text and, after a refused submit, the reason under the field (`<id>-error`, linked from the
	 * control with aria-describedby and marked aria-invalid). Story text is serif with `story`.
	 */
	let { id, name, label, value = $bindable(''), multiline = false, rows = 4, story = false, type = 'text', placeholder, required = false, inputmode, accept, multiple = false, help, error = null }: Props = $props();

	const describedBy = $derived([help ? `${id}-help` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined);
</script>

<div class="form-field grid gap-1.5">
	<label for={id} class="label">{label}</label>
	{#if multiline}
		<Textarea {id} {name} {rows} {placeholder} {required} bind:value class={cn(story && 'story-text')} aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy} />
	{:else if type === 'file'}
		<Input {id} {name} type="file" {required} {accept} {multiple} aria-describedby={describedBy} />
	{:else}
		<Input {id} {name} {placeholder} {required} {inputmode} bind:value class={cn(story && 'story-text')} aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy} />
	{/if}
	{#if help}<p class="muted" id="{id}-help">{help}</p>{/if}
	{#if error}<p class="field-error" id="{id}-error" role="alert">{error}</p>{/if}
</div>

<style>
	.field-error {
		margin: 0;
		color: var(--save-failed);
		font-size: 0.85rem;
	}
</style>
