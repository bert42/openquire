/**
 * Paragraph runs and quote location for the checker/editor. Pure. The split/join rule itself lives in
 * #lib/text/paragraphs and the quote normalisation in #lib/text/quote, both shared with the review screen.
 */

import { joinText, splitText, type Split } from '#lib/text/paragraphs';
import { normalise, normaliseQuote } from '#lib/text/quote';

export { joinText, normaliseQuote, splitText, type Split };

/** Opening marker line of a run marked for rewriting. */
export const MARK_OPEN = '<<<REWRITE';
/** Closing marker line of a run marked for rewriting. */
export const MARK_CLOSE = 'REWRITE>>>';

/** Throws unless 1 <= from <= to <= count. */
function checkRun(s: Split, from: number, to: number): void {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > s.paragraphs.length) {
    throw new RangeError(`paragraphs ${from}..${to} are outside 1..${s.paragraphs.length}`);
  }
}

/**
 * Blocks `from`..`to` (1-based, inclusive) with their inner gaps and no outer gap.
 * @param text the whole text
 * @param from first block number
 * @param to last block number
 * @returns the run
 */
export function runText(text: string, from: number, to: number): string {
  const s = splitText(text);
  checkRun(s, from, to);
  return s.paragraphs
    .slice(from - 1, to)
    .map((p, i, a) => p.text + (i < a.length - 1 ? p.gap : ''))
    .join('');
}

/**
 * Replaces blocks `from`..`to` with the trimmed replacement; the gaps around the run are kept.
 * @param text the whole text
 * @param from first block number
 * @param to last block number
 * @param replacement new text for the run
 * @returns the new whole text
 */
export function replaceRun(text: string, from: number, to: number, replacement: string): string {
  const s = splitText(text);
  checkRun(s, from, to);
  const before = s.paragraphs.slice(0, from - 1).map((p) => p.text + p.gap).join('');
  const after = s.paragraphs.slice(to).map((p) => p.text + p.gap).join('');
  return s.lead + before + replacement.trim() + s.paragraphs[to - 1]!.gap + after;
}

/**
 * The text with each block prefixed `[n] ` and gaps normalised to one blank line.
 * @param text the whole text
 * @returns the numbered text
 */
export function numbered(text: string): string {
  return splitText(text)
    .paragraphs.map((p) => `[${p.n}] ${p.text}`)
    .join('\n\n');
}

/**
 * The text with marker lines around blocks `from`..`to`, each alone on its line.
 * @param text the whole text
 * @param from first block number
 * @param to last block number
 * @returns the marked text
 */
export function markRun(text: string, from: number, to: number): string {
  const s = splitText(text);
  checkRun(s, from, to);
  const run = runText(text, from, to);
  return replaceRun(text, from, to, `${MARK_OPEN}\n${run}\n${MARK_CLOSE}`);
}

/** Where a quote sits: paragraph number and offsets into the whole text (end exclusive). */
export type Located = { paragraph: number; start: number; end: number };

/** Finds the quote inside one paragraph's text: exact first, then normalised. Offsets relative to the paragraph. */
function findIn(para: string, quote: string, prepared: string): { start: number; end: number } | null {
  for (const q of new Set([quote, quote.trim()])) {
    const at = para.indexOf(q);
    if (at >= 0) return { start: at, end: at + q.length };
  }
  const { norm, starts, ends } = normalise(para);
  const at = norm.indexOf(prepared);
  if (at < 0) return null;
  let start = starts[at]!;
  let end = ends[at + prepared.length - 1]!;
  // Take emphasis marks hugging the span, so replacing it leaves no orphaned `*` or `_`.
  while (start > 0 && /[*_]/.test(para[start - 1]!)) start--;
  while (end < para.length && /[*_]/.test(para[end]!)) end++;
  return { start, end };
}

/**
 * Locates a quote: the stated paragraph first, then the others nearest first (earlier before
 * later at equal distance); the first hit wins. In each paragraph an exact match is tried before
 * a normalised one. Empty or whitespace-only quotes are not located.
 * @param text the whole text
 * @param paragraph the paragraph number the quote is said to be in
 * @param quote the quoted words
 * @returns the location with offsets into `text`, or null
 */
export function locateQuote(text: string, paragraph: number, quote: string): Located | null {
  if (quote.trim() === '') return null;
  const prepared = normaliseQuote(quote);
  if (prepared === '') return null;
  const s = splitText(text);
  const offsets: number[] = [];
  let pos = s.lead.length;
  for (const p of s.paragraphs) {
    offsets.push(pos);
    pos += p.text.length + p.gap.length;
  }
  const order = s.paragraphs
    .map((p) => p.n)
    .sort((a, b) => Math.abs(a - paragraph) - Math.abs(b - paragraph) || a - b);
  for (const n of order) {
    const hit = findIn(s.paragraphs[n - 1]!.text, quote, prepared);
    if (hit) return { paragraph: n, start: offsets[n - 1]! + hit.start, end: offsets[n - 1]! + hit.end };
  }
  return null;
}

/**
 * Replaces the located quote with the patch, leaving the rest untouched.
 * @param text the whole text
 * @param paragraph the paragraph number the quote is said to be in
 * @param quote the quoted words
 * @param patch replacement text
 * @returns the new text, or null when the quote is not located
 */
export function replaceQuote(text: string, paragraph: number, quote: string, patch: string): string | null {
  const at = locateQuote(text, paragraph, quote);
  return at ? text.slice(0, at.start) + patch + text.slice(at.end) : null;
}
