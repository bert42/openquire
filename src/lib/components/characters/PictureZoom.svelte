<script lang="ts">
	import * as Dialog from '#lib/components/ui/dialog/index';

	/** A picture shown large in a window; a click outside, the close button or Esc closes it. */
	let { src, alt, open = $bindable(false) }: { src: string; alt: string; open?: boolean } = $props();
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="picture-zoom w-auto max-w-[min(92vw,56rem)] p-2 sm:max-w-[min(92vw,56rem)]" data-picture-zoom>
		<Dialog.Title class="sr-only">{alt}</Dialog.Title>
		<Dialog.Description class="sr-only">The picture, larger.</Dialog.Description>
		<img class="zoomed" {src} {alt} />
	</Dialog.Content>
</Dialog.Root>

<style>
	.zoomed {
		display: block;
		max-width: 100%;
		max-height: 86vh;
		width: auto;
		height: auto;
		margin: 0 auto;
		border-radius: calc(var(--radius) - 2px);
	}
</style>
