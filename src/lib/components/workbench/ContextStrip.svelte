<script lang="ts">
	import { tick, untrack } from 'svelte';
	import Portrait from '#lib/components/characters/Portrait.svelte';
	import MeterBar from '#lib/components/MeterBar.svelte';
	import type { CastMember, WorkbenchState } from '#lib/server/data';
	import { headingLabel, noteHeadings } from '#lib/text/headings';
	import { workspaceLine } from '#lib/text/summaries';
	import NotesPanel from './NotesPanel.svelte';

	type Props = {
		storyId: number;
		/** The story notes as the server holds them. */
		notes: string;
		/** Undecided notes suggestions. */
		pending: number;
		cast: Pick<CastMember, 'characterId' | 'name' | 'pictureVersion'>[];
		/** What a Generate request carries now. */
		sent: WorkbenchState['sent'];
		meter: WorkbenchState['meter'];
		onsaved?: () => void;
	};

	/**
	 * The strip under the title: what the model knows, in three rows. Notes (a chip per heading, opening the notes field
	 * in the strip), Cast (chips to the cast page) and Sent (the words and the Generate request's meter).
	 */
	let { storyId, notes, pending, cast, sent, meter, onsaved }: Props = $props();

	let panel = $state<NotesPanel | null>(null);
	let open = $state(false);
	/** Which chip is pressed: a line number as text, or 'story', 'add', 'more'. */
	let active = $state<string | null>(null);
	/** The text of the heading the pressed chip stands for, so the chip follows its heading when lines move. */
	let activeText = $state<string | null>(null);
	/** The notes text the field and the chips share (the server's copy while the field is closed). */
	let text = $state(untrack(() => notes));
	// The server's copy: AutosaveField keeps unsaved typing over it.
	$effect(() => {
		text = notes;
	});

	const headings = $derived(noteHeadings(text));
	const blank = $derived(text.trim() === '');
	const shown = $derived(headings.length > 8 ? headings.slice(0, 7) : headings);
	const more = $derived(headings.length > 8 ? headings.length - 7 : 0);

	/** The chapters as they go out: all in full, or the older ones as summaries. With any chapter the words link to the Older chapters card, where that is chosen. */
	const summaryText = $derived.by(() => {
		if (!sent.summaries) return null;
		const { older, missing } = sent.summaries;
		const line = workspaceLine({ on: true, full: sent.chapters - older, total: sent.chapters, older, summarised: older - missing, missing });
		return line === null ? null : line.charAt(0).toLowerCase() + line.slice(1);
	});
	const chaptersText = $derived(summaryText ?? (sent.chapters === 0 ? 'no chapters yet' : sent.chapters === 1 ? 'chapter 1' : `chapters 1–${sent.chapters}`));
	type SentPart = { text: string; href?: string; summaries?: boolean; banned?: boolean; title?: string };
	const parts = $derived(
		([
			sent.title ? { text: 'title' } : null,
			sent.premise ? { text: 'premise' } : null,
			sent.chapters > 0 ? { text: chaptersText, href: `/stories/${storyId}/writer#older-chapters`, summaries: summaryText !== null, title: 'Choose how older chapters are sent' } : { text: chaptersText },
			sent.notes ? { text: 'notes' } : null,
			sent.cast ? { text: 'cast' } : null,
			{ text: 'the guide' },
			sent.povName ? { text: `from ${sent.povName}'s point of view` } : null,
			sent.banned > 0 ? { text: sent.banned === 1 ? '1 banned phrase' : `${sent.banned} banned phrases`, href: `/stories/${storyId}/writer#banned-phrases`, banned: true, title: 'Edit the banned phrases' } : null,
		] as (SentPart | null)[]).filter((p): p is SentPart => p !== null),
	);

	/** Saves the notes field if it is open; resolves true otherwise. */
	export function flushNotes(): Promise<boolean> {
		return open ? (panel?.flush() ?? Promise.resolve(true)) : Promise.resolve(true);
	}

	/**
	 * Opens the notes at a chip, or folds it when that chip is already pressed.
	 * @param key the chip's key
	 * @param line the line to scroll to (0 for the top)
	 */
	async function openChip(key: string, line: number): Promise<void> {
		if (open && active === key) {
			await close();
			return;
		}
		active = key;
		activeText = headings.find((h) => String(h.line) === key)?.text ?? null;
		open = true;
		await tick();
		panel?.scrollToLine(line);
	}

	/** Flushes a pending save, folds the notes away and puts focus back on the chip. */
	async function close(): Promise<void> {
		await panel?.flush();
		const key = active;
		open = false;
		active = null;
		activeText = null;
		await tick();
		const chip = key === null ? null : document.querySelector<HTMLElement>(`[data-notes-chip="${key}"]`);
		(chip ?? document.getElementById('context-strip'))?.focus();
	}

	// A heading the pressed chip pointed at can be typed away: nothing then points at a line that is gone.
	$effect(() => {
		const key = active;
		if (key === null || key === 'story' || key === 'add' || key === 'more') return;
		// the same line can come to hold another heading when lines above it go: follow the heading by its text
		if (headings.some((h) => h.line === Number(key) && h.text === activeText)) return;
		const moved = headings.find((h) => h.text === activeText);
		active = moved ? String(moved.line) : null;
		if (!moved) activeText = null;
	});
</script>

<section id="context-strip" class="strip" aria-label="Sent with every request" tabindex="-1">
	<div class="row" data-row="notes">
		<span class="row-label">Notes</span>
		<div class="chips">
			{#if headings.length === 0}
				{#if blank}
					<button class="chip dashed" data-notes-chip="add" aria-pressed={open && active === 'add'} onclick={() => void openChip('add', 0)}>+ add notes</button>
				{:else}
					<button class="chip" data-notes-chip="story" aria-pressed={open && active === 'story'} onclick={() => void openChip('story', 0)}>Story notes</button>
				{/if}
			{:else}
				{#each shown as h (h.line)}
					<button class="chip" data-notes-chip={h.line} aria-pressed={open && active === String(h.line)} onclick={() => void openChip(String(h.line), h.line)}>
						{headingLabel(h.text)}
					</button>
				{/each}
				{#if more > 0}
					<button class="chip" data-notes-chip="more" aria-pressed={open && active === 'more'} onclick={() => void openChip('more', 0)}>+{more}</button>
				{/if}
			{/if}
		</div>
		<div class="side">
			{#if pending > 0}
				<a class="notes-suggestions" href="/stories/{storyId}/notes">{pending} {pending === 1 ? 'suggestion' : 'suggestions'}</a>
			{/if}
			{#if open}
				<button type="button" class="strip-close" onclick={() => void close()}>Close</button>
			{/if}
		</div>
	</div>
	{#if open}
		<NotesPanel bind:this={panel} {storyId} {pending} bind:text {onsaved} onfold={() => void close()} />
	{/if}
	<div class="row" data-row="cast">
		<span class="row-label">Cast</span>
		<div class="chips">
			{#if cast.length === 0}<span class="no-cast" data-no-cast>No cast yet: add a character so the writer knows who this story is about</span>{/if}
			{#each cast as m (m.characterId)}
				<a class="cast-chip" href="/stories/{storyId}/cast?member={m.characterId}">
					<span aria-hidden="true" class="cast-dot"><Portrait id={m.characterId} name={m.name} version={m.pictureVersion} size="xs" /></span>
					<span>{m.name}</span>
				</a>
			{/each}
			<a class="chip dashed" class:emphasis={cast.length === 0} href="/stories/{storyId}/cast?add=1">+ add</a>
		</div>
	</div>
	<div class="row" data-row="sent">
		<span class="row-label">Sent</span>
		<span class="sent-words"
			>{#each parts as part, i (part.text)}{i > 0 ? ' · ' : ''}{#if part.href}<a class="sent-summaries" data-sent-chapters={part.banned ? undefined : ''} data-sent-banned={part.banned ? '' : undefined} data-sent-summaries={part.summaries ? '' : undefined} title={part.title} href={part.href}>{part.text}</a>{:else}{part.text}{/if}{/each}</span
		>
		<div id="meter" class="meter-slot"><MeterBar {...meter} /></div>
	</div>
</section>

<style>
	.strip {
		display: grid;
		gap: 0.45rem;
		padding: 0.6rem 0.8rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--card);
	}
	.strip:focus {
		outline: none;
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.45rem;
		min-height: 1.5rem;
	}
	.row-label {
		/* at the first line of chips when they wrap, not centred across both lines */
		align-self: flex-start;
		padding-top: 0.28rem;
		flex: none;
		width: 3.9rem;
		color: var(--muted-foreground);
		font-size: 0.7rem;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.35rem;
		min-width: 0;
		/* shares the row with its label even when the chips wrap onto a second line */
		flex: 1 1 0;
	}
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		padding: 0.15rem 0.65rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--background);
		color: inherit;
		font-size: 0.8rem;
		line-height: 1.5;
		text-decoration: none;
		cursor: pointer;
	}
	.chip:hover {
		background: var(--muted);
	}
	.chip[aria-pressed='true'] {
		border-color: var(--brand);
		background: color-mix(in srgb, var(--brand) 12%, var(--card));
		font-weight: 600;
	}
	.chip.dashed {
		border-style: dashed;
		background: transparent;
		color: var(--muted-foreground);
	}
	.no-cast {
		font-size: 0.82rem;
	}
	.chip.dashed.emphasis {
		border-style: solid;
		border-color: var(--brand);
		background: color-mix(in srgb, var(--brand) 12%, var(--card));
		color: var(--brand);
		font-weight: 600;
	}
	.cast-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		padding: 0.1rem 0.65rem 0.1rem 0.15rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--background);
		color: inherit;
		font-size: 0.8rem;
		text-decoration: none;
	}
	.cast-chip:hover {
		background: var(--muted);
	}
	.cast-dot {
		display: inline-flex;
	}
	.side {
		display: inline-flex;
		align-items: center;
		gap: 0.6rem;
		margin-left: auto;
		font-size: 0.78rem;
	}
	.notes-suggestions,
	.strip-close {
		color: var(--muted-foreground);
		text-decoration: underline;
	}
	.strip-close {
		border: 0;
		background: none;
		font: inherit;
		cursor: pointer;
	}
	.sent-words {
		flex: 1 1 18rem;
		min-width: 0;
		font-size: 0.82rem;
	}
	.sent-summaries {
		color: inherit;
		text-decoration: underline;
		text-decoration-color: var(--border);
	}
	.meter-slot {
		margin-left: auto;
		min-height: 1.25rem;
	}
</style>
