<script lang="ts">
	import * as Dialog from '#lib/components/ui/dialog/index';
	import { Button } from '#lib/components/ui/button/index';
	import { answerConfirm, confirmState } from '#lib/client/confirm.svelte';

	let okButton = $state<HTMLButtonElement | null>(null);

	/** Esc, a click outside or any other dismissal counts as Cancel. */
	function onOpenChange(open: boolean): void {
		if (!open) answerConfirm(false);
	}
</script>

<Dialog.Root open={confirmState.open} {onOpenChange}>
	<Dialog.Content
		id="confirm-dialog"
		class="z-[60]"
		showCloseButton={false}
		onOpenAutoFocus={(e) => {
			e.preventDefault();
			okButton?.focus();
		}}
	>
		<Dialog.Header>
			<Dialog.Title>{confirmState.title}</Dialog.Title>
			<Dialog.Description class="whitespace-pre-line">{confirmState.text}</Dialog.Description>
		</Dialog.Header>
		<Dialog.Footer>
			<Button variant="outline" data-confirm-cancel onclick={() => answerConfirm(false)}>Cancel</Button>
			<Button bind:ref={okButton} data-confirm-ok onclick={() => answerConfirm(true)}>{confirmState.ok}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
