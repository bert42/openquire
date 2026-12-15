<script lang="ts">
	/**
	 * The line on a locked starter (a mature one on the hosted site before the account has its own key): why it cannot
	 * be added, with the way to the Connections page. The server refuses its Add with the same sentence.
	 */
</script>

<p class="starter-lock" data-starter-lock>Not available on the free trial. <a href="/settings/connections">Add your own API key</a> to unlock.</p>

<style>
	.starter-lock {
		margin: 0.3rem 0 0;
		color: var(--muted-foreground);
		font-size: 0.8rem;
		line-height: 1.4;
	}
	.starter-lock a {
		color: var(--brand);
		text-decoration: underline;
	}
</style>
