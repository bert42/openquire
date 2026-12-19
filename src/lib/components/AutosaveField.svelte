<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';
	import { Input } from '#lib/components/ui/input/index';
	import { Textarea } from '#lib/components/ui/textarea/index';
	import { createAutosave, keepUnsent, takeUnsent, type AutosaveState } from '#lib/client/autosave';
	import { autogrow as growing, fit } from '#lib/client/autogrow';
	import { modEnter } from '#lib/client/keys';
	import { cn } from '#lib/utils';

	type Props = {
		url: string;
		field: string;
		value: string;
		label?: string;
		multiline?: boolean;
		story?: boolean;
		autogrow?: boolean;
		placeholder?: string;
		rows?: number;
		id?: string;
		onsaved?: () => void;
		submitTarget?: () => void;
		/** Turns the box's text into the value that is posted (one paragraph into the whole text); read once, at mount. */
		compose?: (value: string) => string;
		/** More fields posted with every save, read as each one goes out (the step the text is based on). */
		extra?: () => Record<string, string>;
		/** Reads a successful save's answer before the next save goes out (the step to base the next one on). */
		onresponse?: (res: Response) => void | Promise<void>;
	} & Omit<HTMLAttributes<HTMLElement>, 'id' | 'placeholder' | 'class'> & { readonly?: boolean; disabled?: boolean };

	/**
	 * An autosaving textarea (multiline) or one-line input. It posts `field=<field>&value=<text>` to url after a pause in
	 * typing and at once on blur; the save state shows on the field (border, ring and the pill in its corner) and the
	 * reason of a failed save under it. A pending save is sent by beacon when the page goes away. Setting value from
	 * outside means the server holds that text (it shows as saved), unless the box has unsaved typing, which wins.
	 * Other attributes (aria-label, readonly, …) go to the box. With compose, the box holds a part of the stored text: what
	 * is posted (and what a beacon carries to the next page) is compose(box text), and the box does not take such text back.
	 */
	let {
		url,
		field,
		value = $bindable(''),
		label,
		multiline = false,
		story = false,
		autogrow = false,
		placeholder,
		rows = 6,
		id: givenId,
		onsaved,
		submitTarget,
		compose,
		extra,
		onresponse,
		...rest
	}: Props = $props();

	const PILL: Record<AutosaveState, string> = { idle: '', pending: 'saving…', saved: '✓ saved', failed: 'not saved' };
	const autoId = $props.id();
	const id = $derived(givenId ?? autoId);
	// Not "<id>-error": that is the block error-slot convention.
	const errorId = $derived(`${id}-save-error`);

	const auto = untrack(() => createAutosave({ url, field, initial: value, compose, extra: () => extra?.() ?? {}, onSaved: (res) => onresponse?.(res) }));
	let saveState = $state<AutosaveState>('idle');
	let saveError = $state<string | null>(null);
	/** The text the box last produced or accepted; a different value comes from outside. */
	let typed = untrack(() => value);
	let box = $state<HTMLTextAreaElement | HTMLInputElement | null>(null);

	/**
	 * Saves now; resolves true once the server holds the box's current text.
	 */
	export function flush(): Promise<boolean> {
		return auto.flush();
	}

	/**
	 * Drops the typing not yet saved, so that neither the pause nor the flush on unmount sends it: for an action about
	 * to replace the text on the server (Revert to generated). Resolves, once a save already out has landed, a restore
	 * function to call when that action is refused: the box's text is then pending again.
	 */
	export function discard(): Promise<() => void> {
		return auto.discard();
	}

	/**
	 * Replaces the box's text as if it had been typed, so it is saved like typing (the chapter's Title box rewriting
	 * the heading line).
	 * @param text the new text of the box
	 */
	export function set(text: string): void {
		typed = text;
		value = text;
		auto.input(text);
		if (autogrow) void tick().then(() => box instanceof HTMLTextAreaElement && fit(box));
	}

	onMount(() => {
		const off = auto.subscribe(() => {
			if (auto.state === 'saved' && saveState !== 'saved') onsaved?.();
			saveState = auto.state;
			saveError = auto.error;
		});
		// Text a beacon carried as the last page went away: that beacon may have landed after this page was served.
		const key = `${url}#${field}`;
		// a composing box holds only part of the stored text: what a beacon carried is a whole text, not for this box
		const unsent = compose ? null : takeUnsent(key);
		if (unsent !== null && unsent !== typed) {
			typed = unsent;
			value = unsent;
			auto.input(unsent);
			void auto.flush();
		}
		// beforeunload comes before the request for the next page (pagehide only once that page has arrived, so its
		// beacon would land after a reload was served the old text); pagehide covers closes that skip beforeunload.
		const onLeave = () => {
			if (auto.state === 'pending' || auto.state === 'failed') keepUnsent(key, compose ? compose(typed) : typed);
			auto.flushOnUnload();
		};
		window.addEventListener('beforeunload', onLeave);
		window.addEventListener('pagehide', onLeave);
		return () => {
			off();
			window.removeEventListener('beforeunload', onLeave);
			window.removeEventListener('pagehide', onLeave);
			void auto.flush(); // leaving the page in-app: do not wait for the pause
		};
	});

	// A value set from outside: the server holds it, unless the box has unsaved typing.
	$effect(() => {
		const next = value;
		untrack(() => {
			if (next === typed) return;
			if (auto.state === 'pending' || auto.state === 'failed') {
				value = typed;
				return;
			}
			typed = next;
			auto.markSaved(next);
			if (autogrow) void tick().then(() => box instanceof HTMLTextAreaElement && fit(box));
		});
	});

	$effect(() => {
		if (!(box instanceof HTMLTextAreaElement) || !autogrow) return;
		const action = growing(box);
		return () => action.destroy?.();
	});

	$effect(() => {
		const run = submitTarget;
		if (!box || !run) return;
		const action = modEnter(box, run);
		return () => action.destroy?.();
	});

	/** A keystroke: remember the text (before value changes, so the effect above sees it is ours) and schedule a save. */
	function onInput(e: Event): void {
		typed = (e.currentTarget as HTMLInputElement | HTMLTextAreaElement).value;
		value = typed;
		auto.input(typed);
	}
</script>

<div class="field-block grid gap-1.5">
	{#if label}<label for={id} class="label">{label}</label>{/if}
	<div class="field" class:single={!multiline} data-autosave data-state={saveState === 'idle' ? undefined : saveState}>
		{#if multiline}
			<Textarea
				{...rest as Record<string, unknown>}
				bind:ref={box as HTMLTextAreaElement | null}
				{value}
				{id}
				name={field}
				{rows}
				{placeholder}
				aria-describedby={errorId}
				class={cn(story && 'story-text')}
				oninput={onInput}
				onblur={() => void auto.flush()}
			/>
		{:else}
			<Input
				{...rest as Record<string, unknown>}
				bind:ref={box as HTMLInputElement | null}
				{value}
				{id}
				name={field}
				{placeholder}
				aria-describedby={errorId}
				class={cn(story && 'story-text')}
				oninput={onInput}
				onblur={() => void auto.flush()}
			/>
		{/if}
		<span class="field-pill" aria-live="polite">{PILL[saveState]}</span>
	</div>
	<p class="field-error" id={errorId} role="alert" hidden={!saveError}>{saveError ?? ''}</p>
</div>

<style>
	/* State changes only touch colour, shadow and opacity, never size or position, so nothing shifts while you type. */
	.field {
		position: relative;
	}
	.field > :global(:is(textarea, input)) {
		width: 100%;
		transition:
			border-color 0.2s ease,
			box-shadow 0.2s ease;
	}
	.field > :global(textarea) {
		padding-bottom: 1.75rem; /* room for the pill, reserved whether or not it shows */
	}
	.field > :global(input) {
		padding-right: 6rem;
	}
	.field[data-state='pending'] > :global(:is(textarea, input)) {
		border-color: var(--save-pending);
		animation: openquire-pulse 1.6s ease-in-out infinite;
	}
	.field[data-state='saved'] > :global(:is(textarea, input)) {
		border-color: var(--save-saved);
		box-shadow: 0 0 0 3px color-mix(in srgb, var(--save-saved) 25%, transparent);
	}
	.field[data-state='failed'] > :global(:is(textarea, input)) {
		border-color: var(--save-failed);
		box-shadow: 0 0 0 3px color-mix(in srgb, var(--save-failed) 25%, transparent);
	}
	@keyframes openquire-pulse {
		0%,
		100% {
			box-shadow: 0 0 0 2px color-mix(in srgb, var(--save-pending) 15%, transparent);
		}
		50% {
			box-shadow: 0 0 0 4px color-mix(in srgb, var(--save-pending) 35%, transparent);
		}
	}
	.field-pill {
		position: absolute;
		right: 0.5rem;
		bottom: 0.4rem;
		padding: 0.05rem 0.5rem;
		border-radius: 999px;
		font-family: var(--font-ui);
		font-size: 0.7rem;
		line-height: 1.2rem;
		pointer-events: none;
		opacity: 0;
		transition: opacity 0.3s ease;
	}
	.single .field-pill {
		top: 50%;
		bottom: auto;
		transform: translateY(-50%);
	}
	.field[data-state] .field-pill {
		opacity: 1;
	}
	.field[data-state='pending'] .field-pill {
		color: #92400e;
		background: color-mix(in srgb, var(--save-pending) 20%, var(--card));
	}
	.field[data-state='saved'] .field-pill {
		color: var(--save-saved);
		background: color-mix(in srgb, var(--save-saved) 15%, var(--card));
	}
	.field[data-state='failed'] .field-pill {
		color: var(--save-failed);
		background: color-mix(in srgb, var(--save-failed) 15%, var(--card));
	}
	:global(.dark .field[data-state='pending'] .field-pill) {
		color: var(--save-pending);
	}
	.field-error {
		margin: 0;
		color: var(--save-failed);
		font-size: 0.85rem;
	}
	@media (prefers-reduced-motion: reduce) {
		.field[data-state='pending'] > :global(:is(textarea, input)) {
			animation: none;
		}
	}
</style>
