/** Underlining the editor's findings in a rendered paragraph of the review screen. */

import type { Category } from '#lib/server/review/reply';
import { normalise, normaliseQuote } from '#lib/text/quote';

/** One finding to underline: its id, its number on the screen, the quoted words, whether the editor was in doubt (a dotted underline), and whether its card is open. */
export type Mark = { id: number; n: number; quote: string; category: Category; possible?: boolean; active: boolean };

/** What the highlight action is given. */
export type HighlightOptions = { marks: Mark[]; onlocated?: (ids: number[]) => void; onpick?: (id: number) => void };

/**
 * Where a quote is in a text: exact first, then normalised (outer quote marks and spaces of the quote trimmed).
 * @param text the paragraph's text content
 * @param quote the quoted words
 * @returns offsets into text (end exclusive), or null
 */
function find(text: string, quote: string): { start: number; end: number } | null {
  if (quote.trim() === '') return null;
  for (const q of new Set([quote, quote.trim()])) {
    const at = text.indexOf(q);
    if (at >= 0) return { start: at, end: at + q.length };
  }
  const prepared = normaliseQuote(quote);
  if (prepared === '') return null;
  const { norm, starts, ends } = normalise(text);
  const at = norm.indexOf(prepared);
  return at < 0 ? null : { start: starts[at]!, end: ends[at + prepared.length - 1]! };
}

/**
 * The text nodes under a node, in document order.
 * @param node the root
 */
function textNodes(node: HTMLElement): Text[] {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const out: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n as Text);
  return out;
}

/**
 * Wraps one mark's quote, text node by text node, in `<mark class="finding cat-<category>">`.
 * @param node the paragraph
 * @param m the mark
 * @returns whether the quote was found
 */
function wrap(node: HTMLElement, m: Mark): boolean {
  const nodes = textNodes(node);
  const at = find(nodes.map((t) => t.data).join(''), m.quote);
  if (!at) return false;
  let pos = 0;
  let last: HTMLElement | null = null;
  for (const t of nodes) {
    const from = Math.max(at.start - pos, 0);
    const to = Math.min(at.end - pos, t.data.length);
    pos += t.data.length;
    if (from >= to) continue;
    let piece = t;
    if (from > 0) piece = piece.splitText(from);
    if (to - from < piece.data.length) piece.splitText(to - from);
    const el = document.createElement('mark');
    el.className = `finding cat-${m.category}${m.possible ? ' possible' : ''}${m.active ? ' active' : ''}`;
    el.dataset.finding = String(m.id);
    el.dataset.n = String(m.n);
    piece.replaceWith(el);
    el.append(piece);
    last = el;
  }
  // the number shows once, after the quote's last piece
  last?.setAttribute('data-end', '');
  return true;
}

/**
 * Takes the wrappers out again, leaving the paragraph as it was rendered.
 * @param node the paragraph
 */
function unwrap(node: HTMLElement): void {
  const marks = node.querySelectorAll('mark.finding');
  if (marks.length === 0) return;
  for (const el of marks) el.replaceWith(...el.childNodes);
  node.normalize();
}

/**
 * Svelte action for a rendered paragraph: wraps each mark's quote in
 * `<mark class="finding cat-<category>" data-finding="<id>" data-n="<n>">`, text node by text node (a quote may cross
 * inline elements); the mark of the open card also gets `active`, and the quote's last piece `data-end` (where the
 * number shows). Matching as locateQuote's normalisation, against
 * textContent. Reports which ids were found via onlocated; a click on a mark calls onpick with its id. update() re-does
 * it from the pristine paragraph; destroy() takes the wrappers out.
 * @param node the element holding the rendered paragraph
 * @param opts the marks and callbacks
 */
export function highlight(node: HTMLElement, opts: HighlightOptions): { update(o: HighlightOptions): void; destroy(): void } {
  let current = opts;

  /** Re-wraps the current marks and reports the ids found. */
  function apply(): void {
    unwrap(node);
    const found = current.marks.filter((m) => wrap(node, m)).map((m) => m.id);
    current.onlocated?.(found);
  }

  /** A click on an underline picks its finding. */
  function onClick(e: MouseEvent): void {
    const el = (e.target as Element | null)?.closest?.('mark.finding') as HTMLElement | null;
    if (el && node.contains(el)) current.onpick?.(Number(el.dataset.finding));
  }

  node.addEventListener('click', onClick);
  apply();
  return {
    update(o) {
      current = o;
      apply();
    },
    destroy() {
      node.removeEventListener('click', onClick);
      unwrap(node);
    },
  };
}
