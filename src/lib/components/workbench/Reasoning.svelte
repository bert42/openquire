<script lang="ts">
	/**
	 * The collapsed "thinking" disclosure: the model's reasoning as plain text, with a token count only when the provider
	 * reported one.
	 */
	let { text, tokens, open = false }: { text: string; tokens: number | null; open?: boolean } = $props();
</script>

<details class="thinking" {open}>
	<summary>thinking{tokens !== null ? ` · ${tokens} tokens` : ''}</summary>
	<div class="thinking-text">{text}</div>
</details>

<style>
	.thinking {
		margin-bottom: 0.35rem;
		color: var(--muted-foreground);
		font-family: var(--font-ui);
		font-size: 0.75rem;
	}
	.thinking > summary {
		width: fit-content;
		cursor: pointer;
	}
	.thinking-text {
		max-height: 16rem;
		overflow: auto;
		margin-top: 0.25rem;
		padding: 0.35rem 0.6rem;
		border-left: 2px solid var(--border);
		white-space: pre-wrap;
	}
</style>
