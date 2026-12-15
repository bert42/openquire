/** Quote matching shared by the server (locateQuote) and the review screen's highlight: one normalisation for both. Pure, no dependencies. */

/** Quote marks trimmed from both ends of a quote before matching. */
export const QUOTE_MARKS = /^["'\u2018\u2019\u201c\u201d\u00ab\u00bb]+|["'\u2018\u2019\u201c\u201d\u00ab\u00bb]+$/g;

/**
 * Normalises for matching: curly quotes to straight, whitespace runs to one space, `*` and `_` dropped.
 * `starts[i]`/`ends[i]` are the original offsets bounding normalised char i.
 */
export function normalise(s: string): { norm: string; starts: number[]; ends: number[] } {
  let norm = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (let j = 0; j < s.length; j++) {
    const c = s[j]!;
    if (c === '*' || c === '_') continue;
    if (/\s/.test(c)) {
      let k = j;
      while (k + 1 < s.length && /\s/.test(s[k + 1]!)) k++;
      if (norm.endsWith(' ')) ends[ends.length - 1] = k + 1;
      else {
        norm += ' ';
        starts.push(j);
        ends.push(k + 1);
      }
      j = k;
      continue;
    }
    norm += /[\u2018\u2019]/.test(c) ? "'" : /[\u201c\u201d]/.test(c) ? '"' : c;
    starts.push(j);
    ends.push(j + 1);
  }
  return { norm, starts, ends };
}

/**
 * A quote as compared for matching: curly quotes straightened, whitespace runs made one space, `*` and `_` dropped,
 * outer quote marks and spaces trimmed. Two quotes that normalise alike locate the same passage.
 * @param quote the quoted words
 * @returns the normalised quote
 */
export function normaliseQuote(quote: string): string {
  return normalise(quote).norm.replace(QUOTE_MARKS, '').trim();
}

