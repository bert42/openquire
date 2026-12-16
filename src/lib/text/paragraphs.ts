/** The paragraph rule of a draft's text, shared by the server (review/paragraphs.ts) and the review screen's hand edit. Pure, no dependencies. */

/** A text cut into blocks; `joinText(splitText(t)) === t`. */
export type Split = { lead: string; paragraphs: { n: number; text: string; gap: string }[] };

/**
 * Splits text into blocks separated by one or more blank lines (lines of only spaces/tabs
 * count as blank; \r\n accepted). `n` starts at 1. `lead` is the blank lines before the first
 * block; `gap` is the exact separator after each block (line end plus blank lines).
 * @param text the whole text
 * @returns the split
 */
export function splitText(text: string): Split {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const blank = (l: string): boolean => /^[ \t]*\r?\n?$/.test(l);
  let i = 0;
  let lead = '';
  while (i < lines.length && blank(lines[i]!)) lead += lines[i++];
  const paragraphs: Split['paragraphs'] = [];
  while (i < lines.length) {
    const block: string[] = [];
    while (i < lines.length && !blank(lines[i]!)) block.push(lines[i++]!);
    const last = block[block.length - 1]!;
    const eol = /\r?\n$/.exec(last)?.[0] ?? '';
    block[block.length - 1] = last.slice(0, last.length - eol.length);
    let gap = eol;
    while (i < lines.length && blank(lines[i]!)) gap += lines[i++];
    paragraphs.push({ n: paragraphs.length + 1, text: block.join(''), gap });
  }
  return { lead, paragraphs };
}

/**
 * Inverse of {@link splitText}: the lead, then each block followed by its gap.
 * @param s a split
 * @returns the original text
 */
export function joinText(s: Split): string {
  return s.lead + s.paragraphs.map((p) => p.text + p.gap).join('');
}
