<script lang="ts">
	/**
	 * Rendered Markdown in the public pages' reading style (the story font, roomy lines, headings, lists, tables, code and
	 * pictures): the legal texts and the blog's articles share it. html must come from the server's renderMarkdown (raw
	 * HTML in the source is escaped there): with the Markdown component and the article's JSON-LD this is one of the app's
	 * only {@html}.
	 */
	let { html, class: className = '' }: { html: string; class?: string } = $props();
</script>

<div class="prose-text {className}">{@html html}</div>

<style>
	.prose-text {
		font-family: var(--font-story);
		font-size: 1.0625rem;
		line-height: 1.7;
		overflow-wrap: break-word;
	}
	.prose-text :global(h1) {
		font-size: 2rem;
		font-weight: 600;
		line-height: 1.2;
		margin: 0.5rem 0 0.75rem;
	}
	.prose-text :global(h2) {
		font-size: 1.3rem;
		font-weight: 600;
		line-height: 1.3;
		margin: 2.25rem 0 0.5rem;
	}
	.prose-text :global(h3) {
		font-size: 1.1rem;
		font-weight: 600;
		line-height: 1.35;
		margin: 1.75rem 0 0.4rem;
	}
	.prose-text :global(p) {
		margin: 0.75rem 0;
	}
	.prose-text :global(ul),
	.prose-text :global(ol) {
		margin: 0.75rem 0;
		padding-left: 1.4rem;
	}
	.prose-text :global(ul) {
		list-style: disc;
	}
	.prose-text :global(ol) {
		list-style: decimal;
	}
	.prose-text :global(li) {
		margin: 0.3rem 0;
	}
	.prose-text :global(a) {
		color: var(--brand);
		text-underline-offset: 3px;
	}
	.prose-text :global(blockquote) {
		margin: 1.25rem 0;
		padding-left: 1rem;
		border-left: 3px solid var(--border);
		color: var(--muted-foreground);
	}
	.prose-text :global(hr) {
		margin: 2.5rem 0;
		border: 0;
		border-top: 1px solid var(--border);
	}
	.prose-text :global(code) {
		font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
		font-size: 0.9em;
		background: var(--muted);
		border-radius: 4px;
		padding: 0.1em 0.35em;
	}
	.prose-text :global(pre) {
		margin: 1.25rem 0;
		padding: 0.85rem 1rem;
		overflow-x: auto;
		background: var(--muted);
		border-radius: 6px;
		line-height: 1.5;
	}
	.prose-text :global(pre code) {
		padding: 0;
		background: none;
	}
	/* A picture takes the column's width, framed like the landing page's. */
	.prose-text :global(img) {
		display: block;
		width: 100%;
		height: auto;
		margin: 1.75rem 0;
		border: 1px solid var(--border);
		border-radius: 0.5rem;
		background: var(--card);
	}
	/* A table wider than the screen scrolls sideways instead of squeezing its columns. */
	.prose-text :global(table) {
		display: block;
		overflow-x: auto;
		max-width: 100%;
		margin: 1.25rem 0;
		border-collapse: collapse;
		font-family: var(--font-ui);
		font-size: 0.9rem;
		line-height: 1.5;
	}
	.prose-text :global(th),
	.prose-text :global(td) {
		min-width: 9rem;
		padding: 0.55rem 0.75rem;
		border: 1px solid var(--border);
		text-align: left;
		vertical-align: top;
	}
	.prose-text :global(th) {
		background: var(--muted);
		font-weight: 600;
	}
</style>
