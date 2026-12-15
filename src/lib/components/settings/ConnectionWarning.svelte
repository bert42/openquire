<script lang="ts">
	import { checkedAgo } from '#lib/time';
	import type { ConnectionStatusView } from './types';

	/** One line above a form whose connection failed its last test; nothing when it works, is untested, or is unset. */
	let { connection }: { connection: ConnectionStatusView | null } = $props();
</script>

{#if connection?.status === 'failing'}
	<p class="connection-warning" role="status">
		This connection was not working when last checked ({checkedAgo(connection.testedAt) || 'never'}). <a href="/settings/connections">Open Connections.</a>
	</p>
{/if}

<style>
	.connection-warning {
		padding: 0.45rem 0.7rem;
		border: 1px solid color-mix(in srgb, var(--destructive, #b3261e) 40%, var(--border));
		border-radius: var(--radius);
		background: color-mix(in srgb, var(--destructive, #b3261e) 8%, transparent);
		color: var(--destructive, #b3261e);
		font-size: 0.875rem;
	}
	.connection-warning a {
		color: inherit;
		text-decoration: underline;
	}
</style>
