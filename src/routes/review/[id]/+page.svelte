<script lang="ts">
	import { onDestroy, tick, untrack } from 'svelte';
	import { enhance, type ActionResult, type SubmitFunction } from '$app/forms';
	import { goto, invalidate } from '$app/navigation';
	import { page } from '$app/state';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AutosaveField from '#lib/components/AutosaveField.svelte';
	import Callout from '#lib/components/Callout.svelte';
	import { Button } from '#lib/components/ui/button/index';
	import FindingCard from '#lib/components/review/FindingCard.svelte';
	import HistoryPanel from '#lib/components/review/HistoryPanel.svelte';
	import ParagraphRow from '#lib/components/review/ParagraphRow.svelte';
	import { stackNotes } from '#lib/client/stack-notes';
	import ReviewBar from '#lib/components/review/ReviewBar.svelte';
	import RewritePreview from '#lib/components/review/RewritePreview.svelte';
	import SelectionBar from '#lib/components/review/SelectionBar.svelte';
	import { confirm } from '#lib/client/confirm.svelte';
	import { acceptConfirm, CHAPTER_CHANGED_CONFIRM, DISCARD_REWORK_CONFIRM } from '#lib/client/confirm-texts';
	import { createGenerationStream, type EndStatus } from '#lib/client/stream.svelte';
	import { toast, type Toast } from '#lib/client/toast';
	import type { Mark } from '#lib/client/highlight';
	import type { FindingView } from '#lib/server/data';
	import type { PageProps } from './$types';

	/**
	 * The review screen of a draft (mockup B, "notes in the margin"): a sticky bar, then a grid with a row per paragraph,
	 * the text on the left with numbered underlines, that paragraph's finding cards on the right, and the kept findings
	 * collapsed at the bottom of the right column. Check starts the editor; the page follows its stream only to learn
	 * the end, then re-reads everything. A paragraph can be edited by hand (pencil or double-click) or picked, alone or
	 * as a run, for the writer's rewrite, which previews in place of the run until it is used or discarded; History
	 * lists every step of the text and goes back to one. Accept chapter (a next-chapter draft), or Save to chapter and
	 * Discard rework (a rework), end the review and leave for the story or the chapter. A closed review only shows the
	 * text, why it is closed and the way back.
	 */
	let { data }: PageProps = $props();

	const UNREADABLE = "The editor's reply could not be read. Check again, or look at the raw reply.";
	const CUT = "The editor's reply was cut off at its output limit. Raise the editor's max output tokens, then check again.";

	const review = $derived(data.review);

	const stream = createGenerationStream();
	/** The check generation being followed (or last followed): each one is attached once. */
	let followedId = $state<number | null>(null);
	/** The stream has ended and the page data is being re-read. */
	let refreshing = $state(false);
	let bar = $state<ReviewBar | null>(null);

	const generation = $derived(review.check?.generation ?? null);
	const storedLive = $derived(generation?.live === true);
	/** The editor is reading: streaming, being re-read after its end, or live on the server (until followed). */
	const live = $derived(stream.live || refreshing || (storedLive && stream.error === null));
	const liveId = $derived(followedId ?? (storedLive ? generation!.id : null));

	type Refusal = {
		error?: string;
		link?: { href: string; label: string };
		scope?: string;
		/** 'chapter-changed': Save to chapter was refused because the chapter changed since the rework started. */
		code?: string;
		/** A refused Try again: the run and instruction, offered again when the old rewrite is already gone. */
		from?: number;
		to?: number;
		instruction?: string;
		finding?: number | null;
	};
	/**
	 * The refusal of the page's last action, shown in the bar ('bar'), on its card ('finding-<id>'), with the rewrite
	 * ('rewrite': the preview or the selection bar) or in the history ('history').
	 */
	let refusal = $state<Refusal | null>(null);

	/**
	 * Notes an action's result: a refusal shows where its scope says, anything else clears it.
	 * @param result the action's result
	 */
	function noteResult(result: ActionResult): void {
		refusal = result.type === 'failure' ? ((result.data ?? {}) as Refusal) : null;
	}

	/**
	 * Follows a check's stream, once per generation.
	 * @param id the generation
	 */
	function follow(id: number): void {
		if (id === followedId) return;
		followedId = id;
		stream.attach(id, (status) => void ended(status));
	}

	/**
	 * The check ended: re-read the page so its findings show, then flash Check: green only for a run that ended done with
	 * a reply that read well, red for an error or a reply that could not be read (or was cut), nothing for a Stop.
	 * @param status how the generation ended
	 */
	async function ended(status: EndStatus): Promise<void> {
		refreshing = true;
		try {
			await invalidate('openquire:review');
		} finally {
			refreshing = false;
		}
		if (status === 'aborted') return;
		bar?.showOutcome(status === 'done' && review.check?.outcome === 'ok' ? 'ok' : 'fail');
	}

	// A check still running when the page loads (a reload, or coming back): follow it at once.
	$effect(() => {
		if (generation?.live) {
			const id = generation.id;
			untrack(() => follow(id));
		}
	});

	onDestroy(() => stream.detach());

	/** Stop: aborts the running check; its stream then ends and the findings stay as they were. */
	async function stop(): Promise<'fail' | void> {
		if (liveId === null) return;
		const res = await fetch(`/api/generations/${liveId}/abort`, { method: 'POST' }).catch(() => null);
		return res?.ok ? undefined : 'fail';
	}

	/** Check / Check again: follows the new check at once. */
	const checkEnhance: SubmitFunction = () => async ({ result, update }) => {
		noteResult(result);
		const id = result.type === 'success' ? result.data?.generationId : undefined;
		if (typeof id === 'number') follow(id);
		await update({ reset: false });
	};

	// --- findings -------------------------------------------------------------------------------------------------

	/** The card the user opened (one at a time). */
	let openId = $state<number | null>(null);
	/** Per paragraph, the underlines the highlight could not find in the rendered text. */
	let missed = $state<Record<number, number[]>>({});

	const activeId = $derived(review.findings.some((f) => f.id === openId && f.state === 'open' && !f.outdated) ? openId : null);
	const activeParagraph = $derived(review.findings.find((f) => f.id === activeId)?.paragraph ?? null);
	const kept = $derived(review.findings.filter((f) => f.state === 'kept'));
	const counts = $derived(review.counts);

	/**
	 * The findings underlined in a paragraph: open ones whose quote is in the text.
	 * @param n paragraph number
	 */
	function marksFor(n: number): Mark[] {
		return review.findings
			.filter((f) => f.paragraph === n && f.state === 'open' && !f.outdated && f.located)
			.map((f) => ({ id: f.id, n: f.n, quote: f.quote, category: f.category, possible: f.confidence === 'possible', active: f.id === activeId }));
	}

	/**
	 * The cards beside a paragraph: its open, outdated and fixed findings (kept ones sit in their own group).
	 * @param n paragraph number
	 */
	const cardsFor = (n: number): FindingView[] => review.findings.filter((f) => f.paragraph === n && f.state !== 'kept');

	/**
	 * Notes which underlines of a paragraph were not found in its rendered text, so their cards show the quote.
	 * @param n paragraph number
	 * @param found the ids that were found
	 */
	function located(n: number, found: number[]): void {
		const lost = marksFor(n)
			.map((m) => m.id)
			.filter((id) => !found.includes(id));
		if ((missed[n] ?? []).join() !== lost.join()) missed = { ...missed, [n]: lost };
	}

	/**
	 * Whether a card shows its quote: the quote is not in the text, or the highlight could not find it.
	 * @param f the finding
	 */
	const showQuote = (f: FindingView) => !f.located || (missed[f.paragraph] ?? []).includes(f.id);

	/**
	 * Opens a card and brings it and its paragraph into view.
	 * @param id the finding
	 */
	async function openCard(id: number): Promise<void> {
		openId = id;
		await tick();
		const f = review.findings.find((x) => x.id === id);
		if (f) document.getElementById(`para-${f.paragraph}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
	}

	/** The open findings (not outdated) whose card is out of sight, above and below the window, in screen order. */
	let offscreen = $state<{ above: number[]; below: number[] }>({ above: [], below: [] });
	/** Where the bar ends, so the "above" pill sits just under it. */
	let barBottom = $state(0);

	/** Notes which open findings' cards are above or below what the window shows (the bar covers the top). */
	function measureFindings(): void {
		const top = document.querySelector('.review-bar')?.getBoundingClientRect().bottom ?? 0;
		barBottom = Math.round(top);
		const above: number[] = [];
		const below: number[] = [];
		for (const el of document.querySelectorAll<HTMLElement>('[data-finding-card][data-state="open"]:not([data-outdated])')) {
			const r = el.getBoundingClientRect();
			if (r.bottom <= top) above.push(Number(el.dataset.findingCard));
			else if (r.top >= window.innerHeight) below.push(Number(el.dataset.findingCard));
		}
		if (above.join() !== offscreen.above.join() || below.join() !== offscreen.below.join()) offscreen = { above, below };
	}

	// measured again whenever the findings or the text change (after the page has drawn them)
	$effect(() => {
		void review.findings;
		void review.paragraphs;
		void tick().then(measureFindings);
	});

	/**
	 * Opens a finding that is out of sight and brings its card to the middle of the window.
	 * @param id the finding
	 */
	async function jumpTo(id: number | undefined): Promise<void> {
		if (id === undefined) return;
		openId = id;
		await tick();
		document.querySelector(`[data-finding-card="${id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
	}

	/**
	 * "1 finding" or "n findings".
	 * @param n how many
	 */
	const findingsWord = (n: number) => (n === 1 ? '1 finding' : `${n} findings`);

	/**
	 * The refusal for one card, if the last refused action was that card's.
	 * @param id the finding
	 */
	const refusalFor = (id: number) => (refusal?.scope === `finding-${id}` ? refusal : null);

	// --- hand edit ------------------------------------------------------------------------------------------------

	/** The paragraph in the edit box (one at a time), with the text as it was when the box opened. */
	let editing = $state<{ n: number; compose: (value: string) => string } | null>(null);
	let editValue = $state('');
	let editField = $state<AutosaveField | null>(null);
	/** The base token ("<id>.<rev>") the edit box's text is based on: taken when it opens, then the one each save answers. */
	let editBase = $state('0');

	/**
	 * Takes the base token a save answered as the base of the next one.
	 * @param res the save's answer ({ base })
	 */
	async function onEditSaved(res: Response): Promise<void> {
		const next = ((await res.json()) as { base?: unknown }).base;
		if (typeof next === 'string') editBase = next;
	}

	/**
	 * Opens the edit box on a paragraph. The text around it is taken as it is now, so every save posts that text with
	 * this paragraph replaced, joined with the original gaps.
	 * @param n paragraph number
	 */
	async function startEdit(n: number): Promise<void> {
		if (editing !== null || !toolsOn) return;
		const lead = review.lead;
		const around = review.paragraphs.map((p) => ({ n: p.n, source: p.source, gap: p.gap }));
		const compose = (value: string) => lead + around.map((p) => (p.n === n ? value : p.source) + p.gap).join('');
		editValue = around.find((p) => p.n === n)?.source ?? '';
		editBase = review.draft.base;
		selection = null;
		editing = { n, compose };
		await tick();
		document.getElementById(`para-edit-${n}`)?.focus();
	}

	/** Done (or Esc): once the server holds the text, re-read the page and close the box; a failed save keeps it open. */
	async function finishEdit(): Promise<'fail' | void> {
		if (editing === null) return;
		if (editField && !(await editField.flush())) return 'fail';
		await invalidate('openquire:review');
		editing = null;
	}

	/**
	 * Esc in the edit box is Done.
	 * @param e the key
	 */
	function onEditKey(e: KeyboardEvent): void {
		if (e.key !== 'Escape') return;
		e.preventDefault();
		void finishEdit();
	}

	// --- selection and rewrite ------------------------------------------------------------------------------------

	/** The paragraphs picked for a rewrite (a contiguous run), the instruction, and the finding it came from. */
	let selection = $state<{ from: number; to: number } | null>(null);
	let anchor = 0;
	let instruction = $state('');
	let fromFinding = $state<number | null>(null);
	let selectionBar = $state<SelectionBar | null>(null);

	const rewrite = $derived(review.rewrite);
	/** A rewrite awaits a decision: everything else is inert. */
	const locked = $derived(rewrite !== null);
	/** Pencil and gutter are offered: the text can change and nothing else is open. */
	const toolsOn = $derived(!locked && editing === null && !review.closed);
	/** Finding actions wait while a rewrite is pending, a paragraph is being edited, or the editor reads. */
	const cardsOff = $derived(live || locked || editing !== null);

	/**
	 * The gutter button. The first click picks a paragraph; a click on another one grows the run to reach it, so a run
	 * needs no modifier key (Shift still measures from the first one picked, and can shrink the run that way). A click
	 * on a picked paragraph takes it out again: the first or last one alone, one in the middle together with those
	 * after it; taking out the only one clears the selection.
	 * @param n paragraph number
	 * @param extend Shift was held
	 */
	function toggleSelect(n: number, extend: boolean): void {
		if (extend && selection) {
			selection = { from: Math.min(anchor, n), to: Math.max(anchor, n) };
			return;
		}
		if (selection && n >= selection.from && n <= selection.to) {
			if (selection.from === selection.to) selection = null;
			else if (n === selection.from) selection = { from: n + 1, to: selection.to };
			else selection = { from: selection.from, to: n - 1 };
			if (selection && (anchor < selection.from || anchor > selection.to)) anchor = selection.from;
			return;
		}
		if (selection) {
			selection = { from: Math.min(selection.from, n), to: Math.max(selection.to, n) };
			return;
		}
		anchor = n;
		selection = { from: n, to: n };
		fromFinding = null;
		instruction = '';
	}

	/**
	 * Rewrite with writer on a finding: picks its paragraph, prefills the instruction with its explanation and puts the
	 * cursor there; the post carries the finding.
	 * @param f the finding
	 */
	async function rewriteFinding(f: FindingView): Promise<void> {
		anchor = f.paragraph;
		selection = { from: f.paragraph, to: f.paragraph };
		instruction = f.explanation;
		fromFinding = f.id;
		await tick();
		selectionBar?.focus();
	}

	// a selection the text no longer has (it changed underneath) is dropped
	$effect(() => {
		if (selection && selection.to > review.paragraphs.length) untrack(() => (selection = null));
	});

	const rwStream = createGenerationStream();
	let rwFollowedId = $state<number | null>(null);
	let rwRefreshing = $state(false);
	const rwGeneration = $derived(rewrite?.generation ?? null);
	/** The writer is still writing the rewrite (or it has just ended and the page is being re-read). */
	const rwLive = $derived(rwStream.live || rwRefreshing || (rwGeneration?.live === true && rwStream.error === null));
	const rwFailure = $derived.by(() => {
		if (rwLive) return null;
		if (rwGeneration?.status === 'error') return rwGeneration.error ?? 'The writer failed.';
		if (rwGeneration?.live && rwStream.error) return rwStream.error;
		return null;
	});

	/**
	 * Follows a rewrite's stream, once per generation; at its end the page is re-read.
	 * @param id the generation
	 */
	function followRewrite(id: number): void {
		if (id === rwFollowedId) return;
		rwFollowedId = id;
		rwStream.attach(id, () => void rewriteEnded());
	}

	/** The rewrite ended: re-read the page for its stored text. */
	async function rewriteEnded(): Promise<void> {
		rwRefreshing = true;
		try {
			await invalidate('openquire:review');
		} finally {
			rwRefreshing = false;
		}
	}

	// A rewrite still being written when the page loads (a reload, or coming back): follow it at once.
	$effect(() => {
		if (rwGeneration?.live) {
			const id = rwGeneration.id;
			untrack(() => followRewrite(id));
		}
	});

	onDestroy(() => rwStream.detach());

	/** Stop: aborts the writer; the rewrite stays with what it wrote so far. */
	async function stopRewrite(): Promise<'fail' | void> {
		const id = rwFollowedId ?? rwGeneration?.id;
		if (id == null) return;
		const res = await fetch(`/api/generations/${id}/abort`, { method: 'POST' }).catch(() => null);
		return res?.ok ? undefined : 'fail';
	}

	/**
	 * Rewrite with writer, Use this, Try again and Discard: a started rewrite is followed at once; a refused Try again
	 * whose rewrite is already gone offers its run and instruction again in the selection bar.
	 */
	const rewriteEnhance: SubmitFunction = () => async ({ result, update }) => {
		noteResult(result);
		if (result.type === 'success') {
			selection = null;
			fromFinding = null;
			instruction = '';
		}
		const id = result.type === 'success' ? result.data?.generationId : undefined;
		if (typeof id === 'number') followRewrite(id);
		await update({ reset: false });
		const r = result.type === 'failure' ? ((result.data ?? {}) as Refusal) : null;
		if (r && review.rewrite === null && typeof r.from === 'number' && typeof r.to === 'number') {
			anchor = r.from;
			selection = { from: r.from, to: r.to };
			instruction = r.instruction ?? '';
			fromFinding = r.finding ?? null;
		}
	};

	const rewriteRefusal = $derived(refusal?.scope === 'rewrite' ? refusal : null);

	/**
	 * The cards beside the rewrite preview: those of every paragraph of its run.
	 * @param from first paragraph
	 * @param to last paragraph
	 */
	const cardsOfRun = (from: number, to: number): FindingView[] => review.findings.filter((f) => f.paragraph >= from && f.paragraph <= to && f.state !== 'kept');

	// --- history --------------------------------------------------------------------------------------------------

	let historyOpen = $state(false);
	const historyRefusal = $derived(refusal?.scope === 'history' ? refusal : null);

	/**
	 * View in the history: the step's text comes with the page load (?step=<id>); null hides it.
	 * @param id the step, or null
	 */
	function viewStep(id: number | null): void {
		const url = new URL(page.url.href);
		if (id === null) url.searchParams.delete('step');
		else url.searchParams.set('step', String(id));
		if (url.search === page.url.search) return;
		void goto(url, { replace: true, reset: false });
	}

	/** Go back to this: the page is re-read; the dialog stays open on the new history. */
	const historyEnhance: SubmitFunction = () => async ({ result, update }) => {
		noteResult(result);
		await update({ reset: false });
	};

	// --- ending the review ----------------------------------------------------------------------------------------

	/** What a finished Accept, Save or Discard returns: where to go and the toast to show there. */
	type Leaving = { location: string; notice: Toast };

	/**
	 * Accept chapter and Discard rework: a success leaves for where the action says and shows its notice there (the
	 * Toaster stays mounted across the navigation); a refusal shows in the bar.
	 */
	const leaveEnhance: SubmitFunction = () => async ({ result, update }) => {
		noteResult(result);
		if (result.type === 'success') return leave(result.data as Leaving);
		await update({ reset: false });
	};

	/**
	 * Goes where a finished action sends the page, then shows its notice.
	 * @param to the location and the notice
	 */
	async function leave(to: Leaving): Promise<void> {
		await goto(to.location, { invalidateAll: true });
		toast(to.notice);
	}

	let saveForm = $state<HTMLFormElement | null>(null);
	/** The next Save to chapter replaces a chapter that changed since the rework started. */
	let overwrite = false;

	/**
	 * Save to chapter: like leaveEnhance, except that a 'chapter-changed' refusal asks whether to replace the chapter
	 * anyway and, if so, posts again with overwrite=1.
	 */
	const saveEnhance: SubmitFunction = ({ formData }) => {
		if (overwrite) formData.set('overwrite', '1');
		overwrite = false;
		return async ({ result, update }) => {
			const changed = result.type === 'failure' && (result.data as Refusal | undefined)?.code === 'chapter-changed';
			if (changed) refusal = null;
			else noteResult(result);
			if (result.type === 'success') return leave(result.data as Leaving);
			await update({ reset: false });
			if (changed && (await confirm(CHAPTER_CHANGED_CONFIRM, { ok: 'Save anyway' }))) {
				overwrite = true;
				saveForm?.requestSubmit();
			}
		};
	};

	/** Accept and Save wait while a paragraph is in the edit box (its last typing may not be saved yet) or the editor reads. */
	const endOff = $derived(editing !== null || live);

	// --- bar ------------------------------------------------------------------------------------------------------

	const title = $derived(review.kind === 'rework' ? `Reworking Chapter ${review.chapter.number}` : `Reviewing draft v${review.draft.version} of Chapter ${review.chapter.number}`);
	/** A check has given findings or read well: the counts mean something. */
	const checked = $derived(review.check !== null && (review.check.outcome === 'ok' || review.findings.length > 0));
	const status = $derived.by((): { text: string; tone: 'idle' | 'busy' | 'ok' | 'open' } => {
		if (live) return { text: 'the editor is reading…', tone: 'busy' };
		if (!checked) return { text: 'not checked yet', tone: 'idle' };
		return { text: `checked · ${counts.open} open · ${counts.fixed} resolved`, tone: counts.open > 0 ? 'open' : 'ok' };
	});
	const staleNote = $derived(!live && checked && review.check?.stale ? 'text changed since the last check' : null);
	const message = $derived.by((): { text: string; tone: 'error' | 'muted' } | null => {
		if (live) return null;
		if (storedLive && stream.error) return { text: stream.error, tone: 'error' };
		if (generation?.status === 'error' && generation.error) return { text: generation.error, tone: 'error' };
		if (generation?.status === 'aborted') return { text: 'Stopped before the editor finished.', tone: 'muted' };
		return null;
	});
	const barRefusal = $derived(refusal?.scope === 'bar' ? refusal : null);
	/** The notice at the top of the margin: reading, nothing to flag, or a reply that could not be used. */
	const notice = $derived.by((): 'reading' | 'none' | 'unreadable' | 'cut' | null => {
		if (live) return 'reading';
		const outcome = review.check?.outcome;
		if (outcome === 'unreadable' || outcome === 'cut') return outcome;
		// only when the latest check itself found nothing, not when the user has dealt with every finding
		if (outcome === 'ok' && review.check?.found === 0) return 'none';
		return null;
	});
	/** The reasoning text of the latest check, shown collapsed once it has ended ('' when the model gave none). */
	const reasoning = $derived(live ? '' : (review.check?.reasoning.trim() ?? ''));
</script>

<svelte:window onscroll={measureFindings} onresize={measureFindings} />

<svelte:head><title>{title} · {review.story.title} · OpenQuire</title></svelte:head>

<div class="review-page">
	<ReviewBar
		bind:this={bar}
		closed={review.closed}
		note={review.chapterChanged && !review.closed ? 'The chapter was changed since this rework started.' : null}
		backHref={review.backHref}
		backLabel={review.kind === 'rework' ? 'Chapter' : 'Workbench'}
		{title}
		storyTitle={review.story.title}
		{status}
		{staleNote}
		meter={review.editor.meter}
		checkLabel={review.check ? 'Check again' : 'Check'}
		{live}
		checkDisabled={editing !== null}
		sentHref={generation ? `/generations/${generation.id}/request` : null}
		canStop={liveId !== null}
		{stop}
		{checkEnhance}
		refusal={barRefusal}
		{message}
	>
		{#snippet actions()}
			<Button variant="ghost" size="sm" id="history-btn" disabled={editing !== null} onclick={() => (historyOpen = true)}>History</Button>
			{#if review.kind === 'next'}
				<form method="post" action="?/accept" use:enhance={leaveEnhance} class="contents">
					<ActionButton
						id="accept-btn"
						label="Accept chapter"
						busyLabel="Accepting…"
						variant="accent"
						size="sm"
						disabled={endOff}
						confirm={acceptConfirm({ incomplete: review.draft.incomplete, open: counts.open })}
						confirmLabel="Accept"
					/>
				</form>
			{:else}
				<form bind:this={saveForm} method="post" action="?/saveRework" use:enhance={saveEnhance} class="contents">
					<ActionButton
						id="save-rework-btn"
						label="Save to chapter"
						busyLabel="Saving…"
						variant="accent"
						size="sm"
						disabled={endOff}
						quiet={(form) => (form as Refusal | null)?.code === 'chapter-changed'}
					/>
				</form>
				<form method="post" action="?/discardRework" use:enhance={leaveEnhance} class="contents">
					<ActionButton label="Discard rework" busyLabel="Discarding…" variant="ghost" size="sm" confirm={DISCARD_REWORK_CONFIRM} confirmLabel="Discard" />
				</form>
			{/if}
		{/snippet}
	</ReviewBar>

	{#if review.closed}
		<main class="review-grid">
			<div class="closed-note">
				<Callout tone="info" id="review-closed">{review.kind === 'rework' ? 'This rework was already saved.' : 'This chapter was already accepted.'}</Callout>
			</div>
			{#each review.paragraphs as p, i (p.n)}
				<ParagraphRow paragraph={p} marks={[]} first={i === 0} last={i === review.paragraphs.length - 1} />
			{/each}
		</main>
	{:else}

		<HistoryPanel bind:open={historyOpen} steps={review.steps} view={data.stepView} onview={viewStep} refusal={historyRefusal} submit={historyEnhance} />

		<main class="review-grid" use:stackNotes>
			{#snippet noticeBlock()}
				{#if notice}
					<div id="review-notice" class="review-notice" data-notice={notice}>
						{#if notice === 'reading'}
							<div class="reading" role="status"><span class="reading-dot" aria-hidden="true"></span>The editor is reading…</div>
						{:else if notice === 'none'}
							<Callout tone="success">The editor found nothing to flag.</Callout>
						{:else}
							<Callout tone="warn">
								<p>{notice === 'cut' ? CUT : UNREADABLE}</p>
								{#if notice === 'cut'}<p class="notice-link"><a href={review.editor.settingsHref}>Editor settings</a></p>{/if}
								{#if review.check?.reply != null}
									<details class="raw-reply">
										<summary>Raw reply</summary>
										<pre>{review.check.reply}</pre>
									</details>
								{/if}
							</Callout>
						{/if}
					</div>
				{/if}
				{#if reasoning}
					<details id="editor-reasoning" class="raw-reply editor-reasoning">
						<summary>How the editor read it</summary>
						<pre>{reasoning}</pre>
					</details>
				{/if}
			{/snippet}

			{#if review.paragraphs.length === 0}
				<div class="para-empty">
					<p class="muted">This draft has no text yet.</p>
					{@render noticeBlock()}
				</div>
			{/if}
			{#snippet cardList(list: FindingView[])}
				{#each list as f (f.id)}
					<FindingCard
						finding={f}
						open={f.id === activeId}
						showQuote={showQuote(f)}
						refusal={refusalFor(f.id)}
						disabled={cardsOff}
						onopen={() => void openCard(f.id)}
						onrewrite={toolsOn ? () => void rewriteFinding(f) : undefined}
						onresult={noteResult}
					/>
				{/each}
			{/snippet}

			{#snippet editor()}
				{#if editing}
					<div class="para-editor">
						<AutosaveField
							bind:this={editField}
							bind:value={editValue}
							url="/api/drafts/{review.draft.id}/autosave"
							field="text"
							compose={editing.compose}
							extra={() => ({ base: String(editBase) })}
							onresponse={onEditSaved}
							id="para-edit-{editing.n}"
							aria-label="Paragraph {editing.n}"
							multiline
							story
							autogrow
							rows={3}
							onkeydown={onEditKey}
						/>
						<div class="para-editor-actions">
							<span class="muted">Saved as you type · Esc when done</span>
							<ActionButton label="Done" busyLabel="Saving…" size="sm" onclick={finishEdit} />
						</div>
					</div>
				{/if}
			{/snippet}

			{#snippet selectionBlock()}
				{#if selection}
					<SelectionBar
						bind:this={selectionBar}
						bind:instruction
						from={selection.from}
						to={selection.to}
						pov={review.pov}
						findingId={fromFinding}
						refusal={rewriteRefusal}
						submit={rewriteEnhance}
						onclear={() => (selection = null)}
					/>
				{/if}
			{/snippet}

			{#snippet previewBlock()}
				{#if rewrite}
					{#key rewrite.id}
						<RewritePreview
							{rewrite}
							live={rwLive}
							streamed={rwStream.content}
							failure={rwFailure}
							stopped={!rwLive && rwGeneration?.status === 'aborted'}
							sentHref={rwGeneration ? `/generations/${rwGeneration.id}/request` : null}
							refusal={rewriteRefusal}
							submit={rewriteEnhance}
							stop={stopRewrite}
						/>
					{/key}
				{/if}
			{/snippet}

			{#each review.paragraphs as p, i (p.n)}
				{#if rewrite && p.n >= rewrite.from && p.n <= rewrite.to}
					{#if p.n === rewrite.from}
						<ParagraphRow paragraph={p} marks={[]} first={i === 0} last={rewrite.to === review.paragraphs.length} rewriteRow body={previewBlock}>
							{#snippet notes()}
								{#if i === 0}{@render noticeBlock()}{/if}
								{@render cardList(cardsOfRun(rewrite.from, rewrite.to))}
							{/snippet}
						</ParagraphRow>
					{/if}
				{:else}
					<ParagraphRow
						paragraph={p}
						marks={marksFor(p.n)}
						first={i === 0}
						last={i === review.paragraphs.length - 1}
						active={activeParagraph === p.n}
						selected={selection !== null && p.n >= selection.from && p.n <= selection.to}
						tools={toolsOn}
						picking={selection !== null}
						body={editing?.n === p.n ? editor : undefined}
						below={selection?.to === p.n ? selectionBlock : undefined}
						onlocated={(ids) => located(p.n, ids)}
						onpick={(id) => void openCard(id)}
						onselect={(extend) => toggleSelect(p.n, extend)}
						onedit={() => void startEdit(p.n)}
					>
						{#snippet notes()}
							{#if i === 0}{@render noticeBlock()}{/if}
							{@render cardList(cardsFor(p.n))}
						{/snippet}
					</ParagraphRow>
				{/if}
			{/each}

			{#if kept.length > 0}
				<div class="kept-row">
					<div></div>
					<details id="kept" class="kept">
						<summary>Kept as is ({kept.length})</summary>
						<div class="kept-list">
							{#each kept as f (f.id)}
								<FindingCard finding={f} showQuote refusal={refusalFor(f.id)} disabled={cardsOff} onresult={noteResult} />
							{/each}
						</div>
					</details>
				</div>
			{/if}
		</main>
	{/if}

	{#if !review.closed && offscreen.above.length > 0}
		<button type="button" class="more-findings more-above" style="top: {barBottom + 10}px" onclick={() => void jumpTo(offscreen.above.at(-1))}>↑ {findingsWord(offscreen.above.length)} above</button>
	{/if}
	{#if !review.closed && offscreen.below.length > 0}
		<button type="button" class="more-findings more-below" onclick={() => void jumpTo(offscreen.below[0])}>↓ {findingsWord(offscreen.below.length)} below</button>
	{/if}
</div>

<style>
	/* Open findings out of sight: a pill at the edge they are beyond; a click goes to the nearest one. */
	.more-findings {
		position: fixed;
		left: 50%;
		z-index: 30;
		transform: translateX(-50%);
		padding: 0.35rem 0.9rem;
		border: 1px solid color-mix(in srgb, var(--brand) 45%, var(--border));
		border-radius: 999px;
		background: var(--card);
		box-shadow: 0 4px 14px rgb(0 0 0 / 0.18);
		color: var(--foreground);
		font-size: 0.8rem;
		font-weight: 600;
		cursor: pointer;
	}
	.more-findings:hover {
		border-color: var(--brand);
	}
	.more-below {
		bottom: 1rem;
	}
	.review-page {
		--review-max: 1440px;
		--review-cols: minmax(0, 3fr) minmax(0, 2fr);
		--review-gap: 2rem;
		--review-bar-h: 3.5rem;
		min-height: 100vh;
	}
	.review-grid {
		max-width: var(--review-max);
		margin: 0 auto;
		padding: 1.5rem 1.5rem 4rem;
	}
	.kept-row {
		display: grid;
		grid-template-columns: var(--review-cols);
		column-gap: var(--review-gap);
		margin-top: 1.25rem;
	}
	.kept > summary {
		gap: 0.4rem;
		color: var(--muted-foreground);
		font-size: 0.8rem;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}
	.kept > summary::before {
		content: '▸';
		transition: transform 0.15s ease;
	}
	.kept[open] > summary::before {
		transform: rotate(90deg);
	}
	.kept-list {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		margin-top: 0.6rem;
	}
	.review-notice :global(.callout p) {
		margin: 0;
	}
	.notice-link {
		margin-top: 0.35rem !important;
	}
	.notice-link a {
		text-decoration: underline;
	}
	.raw-reply {
		margin-top: 0.5rem;
	}
	.editor-reasoning pre {
		font-family: var(--font-ui);
		font-size: 0.8rem;
		line-height: 1.5;
	}
	.raw-reply > summary {
		color: var(--muted-foreground);
		font-size: 0.8rem;
		text-decoration: underline;
	}
	.raw-reply pre {
		max-height: 18rem;
		margin-top: 0.4rem;
		padding: 0.5rem 0.6rem;
		overflow: auto;
		border-radius: calc(var(--radius) - 4px);
		background: var(--background);
		font-size: 0.75rem;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.reading {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		padding: 0.85rem 1rem;
		border: 1px dashed color-mix(in srgb, var(--brand) 45%, var(--border));
		border-radius: calc(var(--radius) - 2px);
		background: color-mix(in srgb, var(--brand) 6%, var(--card));
		color: var(--muted-foreground);
		font-family: var(--font-story);
		font-size: 0.95rem;
		font-style: italic;
	}
	.reading-dot {
		width: 0.5rem;
		height: 0.5rem;
		border-radius: 999px;
		background: var(--brand);
		animation: reading-pulse 1.4s ease-in-out infinite;
	}
	.para-editor {
		display: grid;
		gap: 0.4rem;
		margin: 0.1rem 0 1.15rem;
	}
	.para-editor :global(textarea) {
		font-size: 18px;
		line-height: 1.72;
	}
	.para-editor-actions {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 0.75rem;
		font-size: 0.75rem;
	}
	.para-empty {
		display: grid;
		gap: 1rem;
	}
	.closed-note {
		max-width: 46rem;
		margin-bottom: 1.25rem;
	}
	@keyframes reading-pulse {
		50% {
			opacity: 0.25;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.reading-dot {
			animation: none;
		}
	}
	@media (max-width: 899px) {
		.kept-row {
			grid-template-columns: minmax(0, 1fr);
		}
	}
</style>
