/** Pure text operations on one text of a cast member: one proposed change applied to the free text, or null when it cannot be. */

/** The four texts a suggestion can change: the library sheet's three, and the story's own layer (`story_characters.layer`). */
export type CastField = 'personality' | 'looks' | 'voice' | 'story';

/** What a suggestion does to a text. old: the passage to find (replace, remove); new: the text to put (add, replace). */
export type CastChange = { op: 'add' | 'replace' | 'remove'; old: string; new: string };

/** A name placeholder exactly as `fillNames` (workbench/context.ts) reads it: {{char}}, {{user}}, <bot>, <user>, any case. */
const PLACEHOLDER = /\{\{(?:char|user)\}\}|<(?:bot|user)>/gi;

/** A list marker at the start of a line. */
const LIST_LINE = /^[ \t]*[-*•]\s/;

/** A line that holds only a list marker. */
const BARE_MARKER = /^[ \t]*[-*•]?[ \t]*\r?$/;

/** A blank line (its newline left out). */
const BLANK = /^[ \t]*\r?$/;

/**
 * Closes the gap a removed line left between paragraphs: blank lines left at the start of the text go, blank lines left
 * at its end go (back to the last line with text, keeping the newline that ended it), and two blank lines left where one
 * stood become one.
 * @param text the text with the emptied line already taken out
 * @param at where the removed line was: the start of the line that now follows it, or the text's length
 */
function closeBlankLines(text: string, at: number): string {
  /** The line starting at i: its end (before the newline) and the offset after its newline, or null at the end. */
  const lineAt = (i: number) => {
    if (i >= text.length) return null;
    const nl = text.indexOf('\n', i);
    return nl < 0 ? { end: text.length, next: text.length } : { end: nl, next: nl + 1 };
  };
  if (at === 0) {
    let from = 0;
    for (let line = lineAt(from); line && line.next > line.end && BLANK.test(text.slice(from, line.end)); line = lineAt(from)) from = line.next;
    return text.slice(from);
  }
  /** The start of the line that ends with the newline just before i. */
  const startBefore = (i: number) => text.lastIndexOf('\n', i - 2) + 1;
  const prevBlank = (i: number) => i > 0 && text[i - 1] === '\n' && startBefore(i) > 0 && BLANK.test(text.slice(startBefore(i), i - 1));
  if (at >= text.length) {
    let to = at;
    while (prevBlank(to)) to = startBefore(to);
    return text.slice(0, to);
  }
  const here = lineAt(at);
  if (here && here.next > here.end && prevBlank(at) && BLANK.test(text.slice(at, here.end))) return text.slice(0, at) + text.slice(here.next);
  return text;
}

/**
 * Where an add joins the text: nothing when the text already ends in a newline (or, for the one-space case, a space),
 * a newline when the text has more than one line or its last line is a list item, else one space. CRLF texts keep CRLF.
 * @param text the text now, not blank
 */
function separator(text: string): string {
  if (/\n$/.test(text)) return '';
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  const multi = text.includes('\n') || LIST_LINE.test(lines.at(-1) ?? '');
  if (multi) return text.includes('\r\n') && !/[^\r]\n/.test(text) ? '\r\n' : '\n';
  return /[ \t]$/.test(text) ? '' : ' ';
}

/**
 * Splits raw text into tokens, each a whole placeholder or one plain character, with the filled form of each.
 * @param text the raw text
 * @param fill fills placeholders in a string
 * @returns the filled text, and for each filled offset where a non-empty token starts (or ends) the raw offset
 */
function walk(text: string, fill: (raw: string) => string): { filled: string; starts: Map<number, number>; ends: Map<number, number> } {
  const starts = new Map<number, number>();
  const ends = new Map<number, number>();
  let filled = '';
  let rawAt = 0;
  const take = (raw: string, out: string) => {
    if (out !== '') {
      starts.set(filled.length, rawAt);
      ends.set(filled.length + out.length, rawAt + raw.length);
    }
    filled += out;
    rawAt += raw.length;
  };
  for (const m of text.matchAll(PLACEHOLDER)) {
    for (const ch of text.slice(rawAt, m.index)) take(ch, ch);
    take(m[0], fill(m[0]));
  }
  for (const ch of text.slice(rawAt)) take(ch, ch);
  return { filled, starts, ends };
}

/**
 * Where the quoted passage sits in the raw text: its first exact occurrence there; else, with a filler, its first
 * occurrence in the filled text that starts and ends on a token boundary (a whole placeholder or a plain character),
 * mapped back to the raw offsets. A passage that starts or ends inside a filled name cannot be mapped.
 * @param text the raw text
 * @param quote the passage, trimmed
 * @param fill fills placeholders, when the quote may use the filled names
 * @returns the raw range, or null
 */
function locate(text: string, quote: string, fill?: (raw: string) => string): { start: number; end: number } | null {
  const raw = text.indexOf(quote);
  if (raw >= 0) return { start: raw, end: raw + quote.length };
  if (!fill) return null;
  const { filled, starts, ends } = walk(text, fill);
  for (let at = filled.indexOf(quote); at >= 0; at = filled.indexOf(quote, at + 1)) {
    const start = starts.get(at);
    const end = ends.get(at + quote.length);
    if (start !== undefined && end !== undefined && end > start) return { start, end };
  }
  return null;
}

/**
 * The text after a passage is cut out at `at`: a line left empty (or holding a bare list marker) goes with its newline,
 * and so does a blank line it leaves stranded (at the start or end of the text, or doubled between two paragraphs); a
 * doubled space is closed, and a space stranded at the start or end of a line goes.
 * @param text the text with the passage already cut out
 * @param at the offset where the passage was
 */
function tidy(text: string, at: number): string {
  const lineStart = at === 0 ? 0 : text.lastIndexOf('\n', at - 1) + 1;
  const nl = text.indexOf('\n', at);
  const lineEnd = nl < 0 ? text.length : nl;
  if (BARE_MARKER.test(text.slice(lineStart, lineEnd))) {
    if (nl >= 0) return closeBlankLines(text.slice(0, lineStart) + text.slice(nl + 1), lineStart);
    if (lineStart === 0) return '';
    const cut = text[lineStart - 2] === '\r' ? lineStart - 2 : lineStart - 1;
    // the removed line ended the text without a newline: so does what is left
    return text.slice(0, cut).replace(/(?:\r?\n[ \t]*)+$/, '');
  }
  const before = text[at - 1];
  const here = text[at];
  const space = (c: string | undefined) => c === ' ' || c === '\t';
  if (space(before) && space(here)) return text.slice(0, at) + text.slice(at + 1);
  if (space(before) && (here === undefined || here === '\n' || here === '\r')) {
    let from = at;
    while (from > lineStart && space(text[from - 1])) from--;
    return text.slice(0, from) + text.slice(at);
  }
  if (at === lineStart && space(here)) {
    let to = at;
    while (space(text[to])) to++;
    return text.slice(0, at) + text.slice(to);
  }
  return text;
}

/**
 * Applies one change to a cast member's text. An add appends the trimmed new text (after nothing when the text is
 * blank, a newline when it has a newline or its last line is a list item, else one space). A replace or remove acts on
 * the first exact occurrence of the trimmed old passage in the raw text; failing that, with a `fill`, on its first
 * occurrence in the text with the names filled that maps back onto whole tokens, so a placeholder outside the passage
 * stays as it is and one inside it is replaced by the literal new text. Every other byte is kept.
 * @param text the text now (raw, placeholders unfilled)
 * @param change the change
 * @param fill fills the name placeholders of a string, the way the cast was shown to the editor; leave out to match the raw text only
 * @returns the text after the change, or null when it cannot be applied (a blank new text on an add or replace, a
 *   blank old passage, old equal to new, or a passage that is not there or cannot be mapped back)
 */
export function applyChange(text: string, change: CastChange, fill?: (raw: string) => string): string | null {
  const next = (change.new ?? '').trim();
  if (change.op === 'add') {
    if (next === '') return null;
    if (text.trim() === '') return next;
    return text + separator(text) + next;
  }
  const old = (change.old ?? '').trim();
  if (old === '') return null;
  if (change.op === 'replace' && (next === '' || next === old)) return null;
  const at = locate(text, old, fill);
  if (!at) return null;
  if (change.op === 'replace') return text.slice(0, at.start) + next + text.slice(at.end);
  return tidy(text.slice(0, at.start) + text.slice(at.end), at.start);
}

/**
 * Whether applyChange would succeed.
 * @param text the text now
 * @param change the change
 * @param fill as for applyChange
 */
export function applicable(text: string, change: CastChange, fill?: (raw: string) => string): boolean {
  return applyChange(text, change, fill) !== null;
}
