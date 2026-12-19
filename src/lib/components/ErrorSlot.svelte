<script lang="ts">
	/**
	 * A block's error line: the refusal of the block's last action (a form's `form?.error`), with an optional link that
	 * helps fix it. Hidden while there is no error; the next successful action of the block replaces form, which empties it.
	 */
	let { error = null, link = null }: { error?: string | null; link?: { href: string; label: string } | null } = $props();
</script>

<div class="error-slot" role="alert" hidden={!error}>
	{#if error}
		<p class="error">{error}{#if link}{' '}<a href={link.href}>{link.label.charAt(0).toUpperCase() + link.label.slice(1)}</a>.{/if}</p>
	{/if}
</div>

<style>
	.error-slot {
		color: var(--save-failed);
		font-size: 0.9rem;
	}
	.error-slot p {
		margin: 0;
	}
	.error-slot a {
		text-decoration: underline;
	}
</style>
