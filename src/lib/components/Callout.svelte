<script lang="ts">
	import type { Snippet } from 'svelte';

	/** An inline message box: green for success, red for error, amber for warn, neutral for info. Without content it renders nothing. */
	let {
		tone,
		id,
		role,
		children
	}: { tone: 'success' | 'error' | 'warn' | 'info'; id?: string; role?: string; children?: Snippet } = $props();
</script>

{#if children}
	<div class="callout" data-tone={tone} {id} role={role ?? (tone === 'error' || tone === 'warn' ? 'alert' : 'status')}>
		{@render children()}
	</div>
{/if}

<style>
	.callout {
		padding: 0.6rem 0.8rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--muted);
		color: var(--foreground);
		font-size: 0.875rem;
		overflow-wrap: anywhere;
	}
	.callout[data-tone='success'] {
		border-color: var(--save-saved);
		background: color-mix(in srgb, var(--save-saved) 12%, var(--card));
	}
	.callout[data-tone='error'] {
		border-color: var(--save-failed);
		background: color-mix(in srgb, var(--save-failed) 10%, var(--card));
	}
	.callout[data-tone='warn'] {
		border-color: var(--save-pending);
		background: color-mix(in srgb, var(--save-pending) 14%, var(--card));
	}
</style>
