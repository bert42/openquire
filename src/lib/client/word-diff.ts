/** One part of a word diff: text both sides share, text only the old side has, or text only the new side has. */
export type DiffPart = { op: 'same' | 'del' | 'ins'; text: string };

/** Words (letters, digits, inner apostrophes) or runs of anything else (spaces, punctuation, line breaks). */
const TOKEN = /[\p{L}\p{N}_]+(?:['’][\p{L}\p{N}_]+)*|[^\p{L}\p{N}_]+/gu;

/** The largest LCS table wordDiff builds (cells); a bigger middle is shown as one deletion and one insertion. */
export const MAX_LCS_CELLS = 4_000_000;

/**
 * Cuts a text into diff tokens.
 * @param text the text
 */
const tokens = (text: string): string[] => text.match(TOKEN) ?? [];

/**
 * Appends text to the parts, merging it into the last part when that has the same op.
 * @param parts the parts so far
 * @param op the op of the text
 * @param text the text (nothing is added when empty)
 */
function push(parts: DiffPart[], op: DiffPart['op'], text: string): void {
  if (text === '') return;
  const last = parts.at(-1);
  if (last?.op === op) last.text += text;
  else parts.push({ op, text });
}

/**
 * Word-level diff (tokens = words and whitespace/punctuation runs; LCS). Adjacent parts of the same op are merged.
 * Between two same parts, what was removed comes before what was put in. The common start and end are taken off
 * before the LCS table is built, so a small change in a long text stays cheap. A wordless same part (a space, a
 * comma) between two changes is taken into the change, so a rewritten phrase reads as one deletion and one insertion.
 * A middle whose table would hold more than MAX_LCS_CELLS cells is not diffed: it is one deletion and one insertion
 * between the common start and end, so a huge rewrite cannot stall the page or exhaust its memory.
 * @param before the old text
 * @param after the new text
 * @returns the parts in order: same + del give before, same + ins give after
 */
export function wordDiff(before: string, after: string): DiffPart[] {
  const a = tokens(before);
  const b = tokens(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  if ((n + 1) * (m + 1) > MAX_LCS_CELLS) {
    const parts: DiffPart[] = [];
    push(parts, 'same', a.slice(0, start).join(''));
    push(parts, 'del', midA.join(''));
    push(parts, 'ins', midB.join(''));
    push(parts, 'same', a.slice(endA).join(''));
    return parts;
  }
  // lcs[i * (m + 1) + j]: length of the longest common subsequence of midA[i..] and midB[j..]
  const lcs = new Uint32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * (m + 1) + j] = midA[i] === midB[j] ? lcs[(i + 1) * (m + 1) + j + 1]! + 1 : Math.max(lcs[(i + 1) * (m + 1) + j]!, lcs[i * (m + 1) + j + 1]!);
    }
  }

  const parts: DiffPart[] = [];
  push(parts, 'same', a.slice(0, start).join(''));
  let del = '';
  let ins = '';
  /** Writes the pending removed and inserted text, removed first. */
  const settle = () => {
    push(parts, 'del', del);
    push(parts, 'ins', ins);
    del = '';
    ins = '';
  };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && midA[i] === midB[j]) {
      settle();
      push(parts, 'same', midA[i]!);
      i++;
      j++;
    } else if (j < m && (i === n || lcs[i * (m + 1) + j + 1]! >= lcs[(i + 1) * (m + 1) + j]!)) {
      ins += midB[j++];
    } else {
      del += midA[i++];
    }
  }
  settle();
  push(parts, 'same', a.slice(endA).join(''));
  return absorbGaps(parts);
}

/**
 * Makes a rewritten passage read as phrases rather than word salad: a same part holding no word (a space, a comma)
 * between two changes becomes part of both sides of the change around it, so "Ewan reached up" → "The boots came"
 * shows as one deletion and one insertion instead of three of each.
 * @param parts merged parts (del before ins between sames)
 * @returns the parts with such gaps absorbed, merged again
 */
function absorbGaps(parts: DiffPart[]): DiffPart[] {
  const out: DiffPart[] = [];
  let del = '';
  let ins = '';
  /** Writes the pending change, removed first. */
  const settle = () => {
    push(out, 'del', del);
    push(out, 'ins', ins);
    del = '';
    ins = '';
  };
  parts.forEach((p, i) => {
    if (p.op === 'del') del += p.text;
    else if (p.op === 'ins') ins += p.text;
    else if (i > 0 && i < parts.length - 1 && !/[\p{L}\p{N}_]/u.test(p.text)) {
      del += p.text;
      ins += p.text;
    } else {
      settle();
      push(out, 'same', p.text);
    }
  });
  settle();
  return out;
}
