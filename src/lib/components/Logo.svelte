<script lang="ts">
	/** The OpenQuire mark: an O and a Q, interlocked. Drawn in the current text colour; decorative (the brand link carries the name). */
	let { size = 22 }: { size?: number } = $props();
</script>

<svg class="logo" viewBox="0 0 32 32" width={size} height={size} fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true">
	<circle cx="11" cy="15" r="8.5" />
	<circle cx="21" cy="15" r="8.5" />
	<path d="M25.5 20.5 28.4 23.9" />
</svg>
