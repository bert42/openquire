<script lang="ts" module>
	/** How long the green or red flash stays after an action, in milliseconds. */
	export const FLASH_MS = 1200;
</script>

<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { afterNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { Button, type ButtonSize, type ButtonVariant } from '#lib/components/ui/button/index';
	import { confirm as ask } from '#lib/client/confirm.svelte';
	import { showNotice, SUBMIT_CANCELLED } from '#lib/client/results.svelte';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import { announceModelCall, MODEL_CALL_TEXT } from '#lib/client/model-calls.svelte';

	type Variant = 'primary' | 'outline' | 'ghost' | 'accent' | 'destructive';
	type Outcome = 'ok' | 'fail' | void;

	/**
	 * A button whose action shows on the button itself: disabled with a spinner and busyLabel while it runs, then a
	 * green ✓ or red flash for FLASH_MS.
	 * Without onclick it submits its form (to formaction when given): it is busy from the submit until the form's
	 * result is applied (page.form changes, as the default use:enhance does), the page navigates, or the post is
	 * cancelled before it goes out (SUBMIT_CANCELLED, a red flash); ok when the page
	 * status is below 400, and a success's `notice` is shown (once: the page may show the same notice). With onclick it is busy until the promise settles: 'ok'
	 * flashes green, 'fail' or a throw red, nothing no flash. busy keeps it busy from outside (a live stream); disabled turns it off (nothing to do).
	 * quiet names form results that end the busy state without a flash (a refusal the page asks about instead).
	 * With confirm, it asks through the confirm dialog first (its OK button reads confirmLabel, default "Confirm") and
	 * does nothing on Cancel. size is the button's size (xs for the small actions under an answer).
	 * model marks a button that sends text to a model: a spark before the label and a description saying it costs
	 * credits and takes a moment; while it is busy it announces itself (openquire:model-call, then
	 * openquire:model-call-end), so the model activity indicator wakes up.
	 */
	let {
		label,
		busyLabel,
		busy = false,
		disabled = false,
		variant = 'primary',
		size = 'default',
		confirm,
		confirmLabel,
		formaction,
		onclick,
		quiet,
		id,
		model = false,
		class: className
	}: {
		label: string;
		busyLabel: string;
		busy?: boolean;
		disabled?: boolean;
		variant?: Variant;
		size?: ButtonSize;
		confirm?: string;
		confirmLabel?: string;
		formaction?: string;
		onclick?: () => Promise<Outcome>;
		/** A form result for which no flash shows (a refusal the page turns into a question). */
		quiet?: (form: unknown) => boolean;
		id?: string;
		/** The button sends text to a model (it costs credits and takes a moment). */
		model?: boolean;
		class?: string;
	} = $props();

	const descId = $props.id();

	const VARIANT: Record<Variant, { variant: ButtonVariant; class?: string }> = {
		primary: { variant: 'default' },
		outline: { variant: 'outline' },
		ghost: { variant: 'ghost' },
		accent: { variant: 'default', class: 'bg-brand text-white hover:bg-brand/90' },
		destructive: { variant: 'destructive' }
	};

	let ref = $state<HTMLButtonElement | null>(null);
	/** Our own click or form submission is running. */
	let working = $state(false);
	let flash = $state<'ok' | 'fail' | null>(null);
	let flashTimer: ReturnType<typeof setTimeout> | undefined;
	const isBusy = $derived(busy || working);

	/** Ends our own work and flashes the outcome (none: back to idle). */
	function finish(outcome: 'ok' | 'fail' | null): void {
		working = false;
		clearTimeout(flashTimer);
		flash = outcome;
		if (outcome) flashTimer = setTimeout(() => (flash = null), FLASH_MS);
	}

	/**
	 * Flashes the outcome of work that ends after the button's own part (a stream it started): green for ok, red for fail.
	 * @param outcome how it ended
	 */
	export function showOutcome(outcome: 'ok' | 'fail'): void {
		finish(outcome);
	}

	/** Starts our own work. */
	function start(): void {
		clearTimeout(flashTimer);
		flash = null;
		working = true;
	}

	/** Runs onclick and flashes its outcome. */
	async function run(): Promise<void> {
		start();
		try {
			const outcome = await onclick!();
			finish(outcome === 'ok' || outcome === 'fail' ? outcome : null);
		} catch {
			finish('fail');
		}
	}

	/** A click: confirm first when asked to, then run onclick or submit the form. */
	async function onClick(e: MouseEvent): Promise<void> {
		if (isBusy) {
			e.preventDefault();
			return;
		}
		if (confirm === undefined) {
			if (onclick) await run();
			return; // a submit button: the form's submit event starts the busy state
		}
		e.preventDefault();
		if (!(await ask(confirm, confirmLabel ? { ok: confirmLabel } : {}))) return;
		if (onclick) await run();
		else ref?.form?.requestSubmit(ref);
	}

	/** The button that submits a form when Enter is pressed in it (the first submit button). */
	const defaultSubmitter = (form: HTMLFormElement) => form.querySelector('button:not([type]), button[type="submit"], input[type="submit"]');

	// A submission of our form by this button (or by Enter, when this is the form's default button) makes it busy.
	$effect(() => {
		const form = ref?.form;
		if (!form || onclick) return;
		const onSubmit = (e: SubmitEvent) => {
			if ((e.submitter ?? defaultSubmitter(form)) === ref) start();
		};
		// the post was cancelled before it went out (a box it needed could not be saved): no result will come
		const onCancelled = () => {
			if (working) finish('fail');
		};
		form.addEventListener('submit', onSubmit);
		form.addEventListener(SUBMIT_CANCELLED, onCancelled);
		return () => {
			form.removeEventListener('submit', onSubmit);
			form.removeEventListener(SUBMIT_CANCELLED, onCancelled);
		};
	});

	// The form's result was applied: page.form is a new object (success or failure). SvelteKit clears page.form when
	// the invalidation after a success starts, so a null form is not a result: wait for the next one.
	$effect(() => {
		void page.form;
		untrack(() => {
			if (!working || onclick || page.form == null) return;
			if (quiet?.(page.form)) return finish(null);
			const ok = page.status < 400;
			finish(ok ? 'ok' : 'fail');
			if (ok) showNotice(page.form);
		});
	});

	// A redirect result navigates instead.
	afterNavigate(() => {
		if (working && !onclick) finish('ok');
	});

	// A model button that is busy tells the window, and tells it again when it stops (also when it goes away busy).
	$effect(() => {
		if (!model || !isBusy) return;
		untrack(() => announceModelCall(true));
		return () => announceModelCall(false);
	});

	onDestroy(() => clearTimeout(flashTimer));
</script>

<Button
	bind:ref
	{id}
	type={onclick ? 'button' : 'submit'}
	variant={VARIANT[variant].variant}
	{size}
	class={[VARIANT[variant].class, className]}
	data-action
	data-state={isBusy ? 'busy' : (flash ?? undefined)}
	disabled={isBusy || disabled}
	aria-busy={isBusy ? 'true' : undefined}
	formaction={onclick ? undefined : formaction}
	title={model ? MODEL_CALL_TEXT : undefined}
	aria-describedby={model ? descId : undefined}
	data-model={model ? '' : undefined}
	onclick={onClick}
>
	<span class="btn-spinner" aria-hidden="true"></span>
	{#if model}<Sparkles class="btn-spark size-[0.9em]" aria-hidden="true" />{/if}
	<span class="btn-label">{isBusy ? busyLabel : label}</span>
</Button>
<!-- outside the button, so its text is not part of the button's text -->
{#if model}<span id={descId} hidden>{MODEL_CALL_TEXT}</span>{/if}

<style>
	:global([data-action]) {
		position: relative;
		transition:
			background-color 0.2s ease,
			box-shadow 0.2s ease;
	}
	.btn-spinner {
		display: none;
		width: 0.9em;
		height: 0.9em;
		border: 2px solid currentColor;
		border-right-color: transparent;
		border-radius: 999px;
		animation: openquire-spin 0.7s linear infinite;
	}
	:global([data-action][data-state='busy']) {
		cursor: progress;
	}
	:global([data-action][data-state='busy']) .btn-spinner {
		display: inline-block;
	}
	/* busy, the spinner takes the spark's place */
	:global([data-action][data-state='busy'] .btn-spark) {
		display: none;
	}
	:global([data-action][data-state='ok']) {
		box-shadow: 0 0 0 3px color-mix(in srgb, var(--save-saved) 45%, transparent);
	}
	:global([data-action][data-state='ok']) .btn-label::before {
		content: '✓ ';
	}
	:global([data-action][data-state='fail']) {
		box-shadow: 0 0 0 3px color-mix(in srgb, var(--save-failed) 45%, transparent);
	}
	@keyframes openquire-spin {
		to {
			transform: rotate(360deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.btn-spinner {
			animation: none;
		}
	}
</style>
