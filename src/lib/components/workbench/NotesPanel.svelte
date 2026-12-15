<script lang="ts">
	import AutosaveField from '#lib/components/AutosaveField.svelte';
	import NotesAction from '#lib/components/notes/NotesAction.svelte';

	type Props = {
		storyId: number;
		pending: number;
		/** The notes text the strip and the field share (bound). */
		text?: string;
		onsaved?: () => void;
		/** Esc while the field has focus folds the panel. */
		onfold: () => void;
		onkeydown?: (e: KeyboardEvent) => void;
	};

	/**
	 * The notes editor inside the strip: today's autosaving field (same address, field and id), at most 22rem tall and
	 * scrolling on its own, with the two notes actions under it. Opening from a heading scrolls the field to that line
	 * and puts the caret at its start.
	 */
	let { storyId, pending, text = $bindable(''), onsaved, onfold, onkeydown }: Props = $props();

	let field = $state<AutosaveField | null>(null);

	/** Saves the field now; resolves true once the server holds its text. */
	export function flush(): Promise<boolean> {
		return field?.flush() ?? Promise.resolve(true);
	}

	/**
	 * Scrolls the field so the line is at its top and puts the caret at the start of that line.
	 * @param line the 0-based line of a heading
	 */
	export function scrollToLine(line: number): void {
		const el = document.getElementById('story-notes') as HTMLTextAreaElement | null;
		if (!el) return;
		const lines = text.split('\n');
		const at = Math.min(Math.max(0, line), Math.max(0, lines.length - 1));
		const offset = lines.slice(0, at).reduce((n, l) => n + l.length + 1, 0);
		el.focus({ preventScroll: true });
		el.setSelectionRange(offset, offset);
		// put the line at the top of the box's content (the focus above may have scrolled it elsewhere)
		const style = getComputedStyle(el);
		const pad = Number.parseFloat(style.paddingTop) || 0;
		const lineHeight = Number.parseFloat(style.lineHeight) || 20;
		const top = Math.max(lineTop(el, lines, at), at * lineHeight);
		el.scrollTop = Math.max(0, top - pad);
	}

	/**
	 * The vertical position of a line in a textarea, measured with a hidden mirror of the same width and font.
	 * @param el the textarea
	 * @param lines the field's lines
	 * @param line the 0-based line
	 */
	function lineTop(el: HTMLTextAreaElement, lines: string[], line: number): number {
		const style = getComputedStyle(el);
		const mirror = document.createElement('div');
		const width = Math.max(0, el.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0));
		mirror.style.cssText = [
			'position:absolute',
			'visibility:hidden',
			'top:0',
			'left:-9999px',
			`width:${width}px`,
			`font-family:${style.fontFamily}`,
			`font-size:${style.fontSize}`,
			`line-height:${style.lineHeight}`,
			`letter-spacing:${style.letterSpacing}`,
			'white-space:pre-wrap',
			'overflow-wrap:break-word',
			'word-break:break-word',
			'box-sizing:border-box',
		].join(';');
		mirror.textContent = lines.slice(0, line).join('\n') + (line > 0 ? '\n' : '');
		const marker = document.createElement('span');
		marker.textContent = lines[line] ?? '';
		mirror.appendChild(marker);
		document.body.appendChild(mirror);
		const top = marker.getBoundingClientRect().top - mirror.getBoundingClientRect().top;
		mirror.remove();
		return top;
	}

	/** Esc with focus in the field folds the panel (after flushing), as the chip and Close do. */
	function keydown(e: KeyboardEvent): void {
		if (e.key === 'Escape') {
			e.preventDefault();
			onfold();
			return;
		}
		onkeydown?.(e);
	}
</script>

<div class="notes-panel" data-block="notes-panel">
	<AutosaveField
		bind:this={field}
		url="/api/stories/{storyId}/autosave"
		field="notes"
		bind:value={text}
		id="story-notes"
		multiline
		story
		rows={10}
		aria-label="Story notes (always sent to the model)"
		{onsaved}
		onkeydown={keydown}
	/>
	<p class="notes-foot">Saved as you type · always sent to the model</p>
	<div class="notes-actions">
		<NotesAction {storyId} {pending} label="Build notes from the story" />
		<a class="muted" href="/stories/{storyId}/notes">Suggest from a chapter…</a>
	</div>
</div>

<style>
	.notes-panel {
		display: grid;
		gap: 0.5rem;
		padding: 0.25rem 0 0.75rem;
	}
	:global(#story-notes) {
		height: 22rem;
		max-height: 22rem;
		overflow-y: auto;
		resize: vertical;
	}
	.notes-foot {
		margin: 0;
		color: var(--muted-foreground);
		font-size: 0.78rem;
	}
	.notes-actions {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		flex-wrap: wrap;
		font-size: 0.82rem;
	}
	.notes-actions a {
		text-decoration: underline;
	}
</style>
