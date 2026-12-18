<script lang="ts">
	import { enhance, type ActionResult } from '$app/forms';
	import { submitting } from '#lib/client/results.svelte';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import { selectionIn } from '#lib/client/markdown-copy';
	import { toast } from '#lib/client/toast';
	import { show } from '#lib/components/workbench/WorkPanel.svelte';

	/**
	 * "save selection to pad": appends the text selected in the answer (as Markdown) to the idea pad under a heading
	 * naming the chapter. Without a selection inside the answer it says so in a toast and sends nothing.
	 */
	let { area, chapter, onresult }: { area: HTMLElement | null; chapter: number; onresult?: (result: ActionResult) => void } = $props();

	let text = $state('');

	/** Reports the result to the block (and, when saved, opens the Ideas tab), then applies it as usual. */
	const save = submitting({
		reset: true,
		onResult: (result) => {
			onresult?.(result);
			// the pad lives in the right panel's Ideas tab: bring it into view
			if (result.type === 'success') show('ideas');
		},
	});

	/**
	 * A click with nothing selected in the answer: say so, and keep the form from submitting (before the button
	 * starts its busy state).
	 * @param e the click, caught on its way to the button
	 */
	function onClickCapture(e: MouseEvent): void {
		if (text !== '' || !(e.target instanceof Element) || !e.target.closest('button')) return;
		e.preventDefault();
		e.stopPropagation();
		toast({ message: 'Select some text in the answer first', category: 'info' });
	}

	/** Re-reads the selection: its Markdown when all of it lies in the answer, else nothing. */
	function onSelectionChange(): void {
		text = area ? (selectionIn(area)?.markdown ?? '') : '';
	}
</script>

<svelte:document onselectionchange={onSelectionChange} />

<!-- mousedown would move the focus and could drop the selection before the click: keep it -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<form method="post" action="?/appendToPad" use:enhance={save} class="contents" onmousedown={(e) => e.preventDefault()} onclickcapture={onClickCapture}>
	<input type="hidden" name="text" value={text} />
	<input type="hidden" name="chapter" value={chapter} />
	<ActionButton label="save selection to pad" busyLabel="Saving…" variant="ghost" size="xs" />
</form>
