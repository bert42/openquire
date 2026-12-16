/**
 * The review screen's model: the rules of the page that need no DOM. The hand edit's text (put back together with the
 * paragraph rule the server splits by), the gutter's selection, which finding goes where, and the check's line in the
 * bar. Pure; the page keeps the state and the wiring.
 */

import type { FindingView, ReviewState } from '#lib/server/data';
import { joinText } from '#lib/text/paragraphs';
import type { Mark } from './highlight';

// --- hand edit ------------------------------------------------------------------------------------------------------

/** What the edit box of one paragraph starts with: its text, and how a typed value becomes the whole text. */
export type ParagraphEdit = { value: string; compose: (value: string) => string };

/**
 * Opens a paragraph for a hand edit. The text around it is taken as it is now, so every save posts that text with this
 * paragraph replaced, joined with the original gaps (`joinText`, the server's rule).
 * @param lead the blank lines before the first paragraph
 * @param paragraphs the paragraphs with their source and the gap after each
 * @param n the paragraph to edit
 */
export function editParagraph(lead: string, paragraphs: readonly { n: number; source: string; gap: string }[], n: number): ParagraphEdit {
  const around = paragraphs.map((p) => ({ n: p.n, text: p.source, gap: p.gap }));
  return {
    value: around.find((p) => p.n === n)?.text ?? '',
    compose: (value) => joinText({ lead, paragraphs: around.map((p) => (p.n === n ? { ...p, text: value } : p)) }),
  };
}

// --- selection ------------------------------------------------------------------------------------------------------

/** A run of paragraphs, first and last included. */
export type Run = { from: number; to: number };

/** The gutter's selection: the run picked (null for none) and the paragraph a Shift-click measures from. */
export type Selection = { run: Run | null; anchor: number };

/**
 * A gutter click. The first click picks a paragraph; a click on another one grows the run to reach it, so a run needs
 * no modifier key (Shift measures from the first one picked, and can shrink the run that way). A click on a picked
 * paragraph takes it out again: the first or last one alone, one in the middle together with those after it; taking
 * out the only one clears the selection. When a shrink leaves the anchor outside the run, the anchor moves to its
 * first paragraph.
 * @param s the selection before the click
 * @param n the paragraph clicked
 * @param extend Shift was held
 * @returns the selection after it; `fresh` is true when a new selection started, so the instruction and the finding it
 *   came from are cleared
 */
export function select(s: Selection, n: number, extend: boolean): Selection & { fresh: boolean } {
  const { run, anchor } = s;
  if (!run) return { run: { from: n, to: n }, anchor: n, fresh: true };
  if (extend) return { run: { from: Math.min(anchor, n), to: Math.max(anchor, n) }, anchor, fresh: false };
  if (n >= run.from && n <= run.to) {
    if (run.from === run.to) return { run: null, anchor, fresh: false };
    const next = n === run.from ? { from: n + 1, to: run.to } : { from: run.from, to: n - 1 };
    return { run: next, anchor: anchor < next.from || anchor > next.to ? next.from : anchor, fresh: false };
  }
  return { run: { from: Math.min(run.from, n), to: Math.max(run.to, n) }, anchor, fresh: false };
}

// --- findings -------------------------------------------------------------------------------------------------------

/**
 * The finding whose card is open: the one the user opened, while it is still open and not outdated.
 * @param findings the review's findings
 * @param openId the card the user opened, or null
 */
export function activeFinding(findings: readonly FindingView[], openId: number | null): FindingView | null {
  return findings.find((f) => f.id === openId && f.state === 'open' && !f.outdated) ?? null;
}

/**
 * The findings underlined in a paragraph: open ones, not outdated, whose quote is in the text.
 * @param findings the review's findings
 * @param n paragraph number
 * @param activeId the finding whose card is open, or null
 */
export function marksFor(findings: readonly FindingView[], n: number, activeId: number | null): Mark[] {
  return findings
    .filter((f) => f.paragraph === n && f.state === 'open' && !f.outdated && f.located)
    .map((f) => ({ id: f.id, n: f.n, quote: f.quote, category: f.category, possible: f.confidence === 'possible', active: f.id === activeId }));
}

/**
 * The cards beside a run of paragraphs (one paragraph, or a rewrite's run): its open, outdated and fixed findings;
 * kept ones sit in their own group.
 * @param findings the review's findings
 * @param from first paragraph
 * @param to last paragraph (the first when left out)
 */
export function cardsFor(findings: readonly FindingView[], from: number, to = from): FindingView[] {
  return findings.filter((f) => f.paragraph >= from && f.paragraph <= to && f.state !== 'kept');
}

// --- the check in the bar -------------------------------------------------------------------------------------------

/** The bar's status line: its text and tone. */
export type CheckStatus = { text: string; tone: 'idle' | 'busy' | 'ok' | 'open' };
/** A line under the bar about the last check run: an error, or a Stop. */
export type CheckMessage = { text: string; tone: 'error' | 'muted' };
/** The notice at the top of the margin: reading, nothing to flag, or a reply that could not be used. */
export type CheckNotice = 'reading' | 'none' | 'unreadable' | 'cut';

/** What the bar and the margin say about the check. */
export type CheckView = {
  status: CheckStatus;
  /** 'text changed since the last check' when the latest check read an older text; null otherwise. */
  staleNote: string | null;
  message: CheckMessage | null;
  notice: CheckNotice | null;
  /** The latest check's reasoning, shown collapsed once it has ended ('' while it runs or when the model gave none). */
  reasoning: string;
};

/**
 * What the screen says about the check. A check counts as done once it gave findings or read well; until then the
 * counts mean nothing and the status says "not checked yet".
 * @param review the parts of the review state the line reads
 * @param live the editor is reading (streaming, being re-read, or live on the server)
 * @param streamError the follower's lost-connection sentence, or null
 */
export function checkView(review: Pick<ReviewState, 'check' | 'findings' | 'counts'>, live: boolean, streamError: string | null): CheckView {
  const check = review.check;
  const generation = check?.generation ?? null;
  const checked = check !== null && (check.outcome === 'ok' || review.findings.length > 0);
  const { open, fixed } = review.counts;
  let status: CheckStatus;
  if (live) status = { text: 'the editor is reading…', tone: 'busy' };
  else if (!checked) status = { text: 'not checked yet', tone: 'idle' };
  else status = { text: `checked · ${open} open · ${fixed} resolved`, tone: open > 0 ? 'open' : 'ok' };

  let message: CheckMessage | null = null;
  if (live) message = null;
  else if (streamError) message = { text: streamError, tone: 'error' };
  else if (generation?.status === 'error' && generation.error) message = { text: generation.error, tone: 'error' };
  else if (generation?.status === 'aborted') message = { text: 'Stopped before the editor finished.', tone: 'muted' };

  let notice: CheckNotice | null = null;
  if (live) notice = 'reading';
  else if (check?.outcome === 'unreadable' || check?.outcome === 'cut') notice = check.outcome;
  // only when the latest check itself found nothing, not when the user has dealt with every finding
  else if (check?.outcome === 'ok' && check.found === 0) notice = 'none';

  return {
    status,
    staleNote: !live && checked && check?.stale ? 'text changed since the last check' : null,
    message,
    notice,
    reasoning: live ? '' : (check?.reasoning.trim() ?? ''),
  };
}
