<script lang="ts">
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import { MODEL_CALL_TEXT } from '#lib/client/model-calls.svelte';

	/**
	 * The small spark that marks a control which calls the model (it costs credits and takes a moment), for links and
	 * plain buttons; ActionButton shows it itself with its model prop. The spark is hidden from screen readers: give
	 * the control the description too (MODEL_CALL_TEXT).
	 */
	let { class: className }: { class?: string } = $props();
</script>

<span class={['model-mark', className]} title={MODEL_CALL_TEXT} data-model-mark><Sparkles class="size-[0.9em]" aria-hidden="true" /></span>

<style>
	.model-mark {
		display: inline-flex;
		align-items: center;
		opacity: 0.85;
	}
</style>
