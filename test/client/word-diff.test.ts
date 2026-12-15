import { expect, test } from 'bun:test';
import { wordDiff, type DiffPart } from '#lib/client/word-diff';

/** The text a diff shows on one side: the same parts plus that side's own. */
const side = (parts: DiffPart[], op: 'del' | 'ins') => parts.filter((p) => p.op === 'same' || p.op === op).map((p) => p.text).join('');

test('identical texts are one same part', () => {
  expect(wordDiff('The lamp turned.', 'The lamp turned.')).toEqual([{ op: 'same', text: 'The lamp turned.' }]);
});

test('one word replaced: the old word deleted, then the new one inserted', () => {
  expect(wordDiff('Three men came up.', 'Two men came up.')).toEqual([
    { op: 'del', text: 'Three' },
    { op: 'ins', text: 'Two' },
    { op: 'same', text: ' men came up.' },
  ]);
});

test('an insertion at the end', () => {
  expect(wordDiff('He waited', 'He waited by the door')).toEqual([
    { op: 'same', text: 'He waited' },
    { op: 'ins', text: ' by the door' },
  ]);
});

test('a deletion at the start', () => {
  expect(wordDiff('Slowly the fog lifted.', 'the fog lifted.')).toEqual([
    { op: 'del', text: 'Slowly ' },
    { op: 'same', text: 'the fog lifted.' },
  ]);
});

test('a whitespace-only change is a change of that run alone', () => {
  expect(wordDiff('the  lamp', 'the lamp')).toEqual([
    { op: 'same', text: 'the' },
    { op: 'del', text: '  ' },
    { op: 'ins', text: ' ' },
    { op: 'same', text: 'lamp' },
  ]);
});

test('two empty texts give no parts', () => {
  expect(wordDiff('', '')).toEqual([]);
});

test('adjacent parts never share an op', () => {
  const parts = wordDiff('a b c d e', 'a x y d z');
  for (let i = 1; i < parts.length; i++) expect(parts[i]!.op).not.toBe(parts[i - 1]!.op);
});

const PAIRS: [string, string][] = [
  ['The storm had not let up by midnight.', 'By midnight the storm still had not let up.'],
  ['Two men had come up the stair with him.', 'Four pairs of boots came up the iron stair, unhurried.'],
  ['', 'Nobody spoke.'],
  ['"Okay, guys, chill," Ewan said.', '"Easy now," Ewan said.'],
  ['He watched the lamp turn.\n\nHe counted.', 'He watched the lamp.\n\nThen he counted the seconds.'],
];

test('the same and inserted parts give the new text, the same and deleted parts the old one', () => {
  for (const [before, after] of PAIRS) {
    const parts = wordDiff(before, after);
    expect(side(parts, 'ins')).toBe(after);
    expect(side(parts, 'del')).toBe(before);
  }
});

test('a rewritten phrase is one deletion and one insertion, not word salad', () => {
  expect(wordDiff('Ewan reached up, slowly.', 'The boots came, slowly.')).toEqual([
    { op: 'del', text: 'Ewan reached up' },
    { op: 'ins', text: 'The boots came' },
    { op: 'same', text: ', slowly.' },
  ]);
});

/** n words with a prefix, joined by spaces. */
const run = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => prefix + i).join(' ');

test('a middle too big for the LCS table is one deletion and one insertion between the common start and end', () => {
  // 2100 words + 2099 spaces a side (about 17.6 million cells), every other word shared
  const words = run('w', 2100).split(' ');
  const before = 'Start. ' + words.join(' ') + ' End.';
  const after = 'Start. ' + words.map((w, i) => (i % 2 === 0 ? 'x' + i : w)).join(' ') + ' End.';
  const parts = wordDiff(before, after);
  expect(parts.map((p) => p.op)).toEqual(['same', 'del', 'ins', 'same']);
  expect(parts[0]!.text).toBe('Start. ');
  expect(parts[3]!.text).toBe(' w2099 End.');
  expect(side(parts, 'del')).toBe(before);
  expect(side(parts, 'ins')).toBe(after);
});

test('a big middle with nothing in common at either end is just one deletion and one insertion', () => {
  const before = run('old', 2100);
  const after = run('new', 2100);
  expect(wordDiff(before, after)).toEqual([
    { op: 'del', text: before },
    { op: 'ins', text: after },
  ]);
});

test('a middle under the cap is still diffed word by word', () => {
  // 1000 words + 999 spaces a side: 1999 x 1999 cells, under 4,000,000
  const words = run('w', 1000).split(' ');
  const changed = words.map((w, i) => (i % 2 === 0 ? 'x' + i : w));
  const parts = wordDiff(words.join(' '), changed.join(' '));
  expect(parts.filter((p) => p.op === 'same').length).toBeGreaterThan(100);
});
