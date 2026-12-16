<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import XIcon from '@lucide/svelte/icons/x';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import { modEnter } from '#lib/client/keys';
	import type { RefusalView } from '#lib/results/scopes';

	type Props = {
		/** The selected run (paragraph numbers, inclusive). */
		from: number;
		to: number;
		/** What to change; prefilled with the finding's explanation when started from a finding. */
		instruction: string;
		/** The draft thread's point-of-view member's name, or null for the narrator. */
		pov?: string | null;
		/** The finding the rewrite is started from, carried in the post. */
		findingId?: number | null;
		/** The refusal of the last rewrite action, shown under the bar. */
		refusal?: RefusalView | null;
		submit: SubmitFunction;
		/** Clears the selection. */
		onclear: () => void;
	};

	/**
	 * The dark bar under a selected paragraph run (mockup B): how many paragraphs, what to change (Cmd/Ctrl+Enter
	 * submits) and Rewrite with writer, which posts the run, the instruction and the finding it came from.
	 */
	let { from, to, instruction = $bindable(''), pov = null, findingId = null, refusal = null, submit, onclear }: Props = $props();

	const count = $derived(to - from + 1);
	let input = $state<HTMLInputElement | null>(null);
	let form = $state<HTMLFormElement | null>(null);

	/** Puts the cursor in the instruction, at its end. */
	export function focus(): void {
		input?.focus();
		input?.setSelectionRange(input.value.length, input.value.length);
	}
</script>

<div class="selection" id="selection-bar">
	<form method="post" action="?/rewrite" use:enhance={submit} bind:this={form} class="sel-bar">
		<input type="hidden" name="from" value={from} />
		<input type="hidden" name="to" value={to} />
		{#if findingId !== null}<input type="hidden" name="finding" value={findingId} />{/if}
		<span class="sel-count">{count} {count === 1 ? 'paragraph' : 'paragraphs'}</span>
		{#if pov}<span class="sel-pov">from {pov}'s point of view</span>{/if}
		<input
			bind:this={input}
			bind:value={instruction}
			use:modEnter={() => form?.requestSubmit()}
			name="instruction"
			class="sel-input"
			aria-label="What should the writer change?"
			placeholder="What should the writer change?"
			autocomplete="off"
		/>
		<ActionButton label="Rewrite with writer" busyLabel="Starting…" variant="accent" size="sm" model />
		<button type="button" class="sel-clear" aria-label="Clear the selection" title="Clear the selection" onclick={onclear}><XIcon aria-hidden="true" /></button>
	</form>
	<ErrorSlot error={refusal?.error} link={refusal?.link} />
</div>

<style>
	.selection {
		margin: 0.15rem 0 1.15rem;
		max-width: 66ch;
		margin-inline: auto;
	}
	.sel-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		padding: 0.45rem 0.5rem 0.45rem 0.8rem;
		border-radius: calc(var(--radius) - 2px);
		background: var(--primary);
		color: var(--primary-foreground);
		font-family: var(--font-ui);
		box-shadow: 0 6px 18px -10px rgb(0 0 0 / 0.45);
	}
	.sel-count {
		font-size: 0.8rem;
		font-weight: 600;
		white-space: nowrap;
	}
	.sel-pov {
		font-size: 0.78rem;
		opacity: 0.75;
		white-space: nowrap;
	}
	.sel-input {
		flex: 1 1 14rem;
		min-width: 0;
		height: 2rem;
		padding: 0 0.6rem;
		border: 0;
		border-radius: calc(var(--radius) - 4px);
		background: var(--card);
		color: var(--foreground);
		font-size: 0.85rem;
		outline: none;
	}
	.sel-input:focus-visible {
		box-shadow: 0 0 0 2px var(--brand);
	}
	.sel-clear {
		display: grid;
		place-items: center;
		width: 1.75rem;
		height: 1.75rem;
		border-radius: 999px;
		color: color-mix(in srgb, var(--primary-foreground) 70%, transparent);
	}
	.sel-clear:hover {
		background: color-mix(in srgb, var(--primary-foreground) 14%, transparent);
		color: var(--primary-foreground);
	}
	.sel-clear :global(svg) {
		width: 0.9rem;
		height: 0.9rem;
	}
	.selection :global(.error-slot) {
		margin-top: 0.35rem;
		font-family: var(--font-ui);
		font-size: 0.85rem;
	}
	/* In the dark theme --primary is light: keep the bar dark, a warm raised surface instead. */
	:global(.dark) .sel-bar {
		border: 1px solid color-mix(in srgb, var(--brand) 50%, transparent);
		background: color-mix(in srgb, var(--brand) 20%, var(--background));
		color: var(--foreground);
	}
	:global(.dark) .sel-input {
		background: var(--background);
	}
	:global(.dark) .sel-clear {
		color: var(--muted-foreground);
	}
	:global(.dark) .sel-clear:hover {
		background: var(--muted);
		color: var(--foreground);
	}
</style>
