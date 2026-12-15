<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { goto } from '$app/navigation';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import { confirm as ask } from '#lib/client/confirm.svelte';
	import { replaceSuggestionsConfirm } from '#lib/client/confirm-texts';

	type Props = {
		storyId: number;
		/** When given, the run reads this chapter; else it builds the notes from every chapter. */
		chapterId?: number | null;
		/** How many suggestions already await a decision. */
		pending?: number;
		label?: string;
		variant?: 'outline' | 'ghost' | 'primary' | 'accent';
	};

	/**
	 * Starts a notes run from another screen: a form posted to the story's suggestions screen, which then opens and
	 * follows the run. With undecided suggestions the server refuses; the confirm asks to start again and the confirmed
	 * post carries replace=1. Any other refusal is carried to the suggestions screen, which shows it beside its own start
	 * buttons (a form result does not follow the browser to another page by itself). It calls the model, so it is marked.
	 */
	let { storyId, chapterId = null, pending = 0, label, variant = 'outline' }: Props = $props();

	const action = $derived(chapterId === null ? `/stories/${storyId}/notes?/distill` : `/stories/${storyId}/notes?/suggest`);
	const text = $derived(label ?? (pending > 0 ? `Story notes · ${pending}` : 'Story notes'));

	/** Set while the replace=1 of a confirmed start-over is posted. */
	let replaceNext = false;

	const submit: SubmitFunction = ({ formData, formElement, submitter }) => {
		if (replaceNext) formData.set('replace', '1');
		replaceNext = false;
		return async ({ result, update }) => {
			if (result.type === 'failure') {
				const d = result.data as { code?: string; count?: number };
				if (d.code === 'pending') {
					await update();
					if (await ask(replaceSuggestionsConfirm(d.count ?? 0), { ok: 'Start again' })) {
						replaceNext = true;
						formElement.requestSubmit(submitter ?? undefined);
					}
					return;
				}
				const r = result.data as { error?: string; link?: { href: string; label: string } };
				await goto(`/stories/${storyId}/notes`, { state: { notesRefusal: { error: r.error ?? 'The run could not be started.', link: r.link } } });
				return;
			}
			await update();
		};
	};
</script>

<form method="post" action={action} use:enhance={submit} class="contents">
	{#if chapterId !== null}<input type="hidden" name="chapter" value={chapterId} />{/if}
	<ActionButton label={text} busyLabel="Starting…" {variant} size="sm" model />
</form>
