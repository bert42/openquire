<script lang="ts">
	import { cn } from '#lib/utils';
	import { markdownCopy } from '#lib/client/markdown-copy';

	/**
	 * Rendered Markdown in the serif reading style. html must come from renderMarkdown on the server (raw HTML in the
	 * source is already escaped there, unsafe links neutralised): this is the app's only {@html}.
	 * data-md-area marks it as rendered Markdown; a selection copied from inside it is copied as Markdown.
	 */
	let { html, class: className }: { html: string; class?: string } = $props();
</script>

<div class={cn('prose story-text', className)} data-md-area use:markdownCopy>{@html html}</div>
