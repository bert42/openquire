<script lang="ts">
	import { parseStored, relativeTime } from '#lib/time';

	/** A stored timestamp as relative text ("5 min ago"), with the exact stored time on hover. */
	let { at }: { at: string } = $props();

	const date = $derived(parseStored(at));
</script>

<time datetime={date ? date.toISOString() : undefined} title={at}>{relativeTime(at)}</time>
