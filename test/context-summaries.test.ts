import { expect, test } from 'bun:test';
import { buildMessages, estimateTokens, PLAN_REMINDER, SUMMARIES_HEADING, type ContextInput } from '../src/lib/server/workbench/context';
import { chapterShares } from '../src/lib/server/workbench/window';

const member = { name: 'Mara', tags: [] as string[], personality: 'D', looks: '', voice: '', layer: '' };
const chapter = (n: number, summary = `S${n}`, title = `T${n}`) => ({ body: `C${n}`, title, summary });
const chaptersTo = (n: number) => Array.from({ length: n }, (_, i) => chapter(i + 1));
const base = (over: Partial<ContextInput> = {}): ContextInput => ({
  title: '',
  writerPrompt: 'SP',
  premise: '',
  cast: { members: [member], povName: null },
  notes: 'N',
  planned: [],
  userName: 'Bert',
  brainstormInstruction: 'BI',
  chapters: chaptersTo(6),
  action: { kind: 'generate', guide: 'G', chapterNumber: 7, template: 'W {n} {guide}' },
  ...over,
});
const ACTIONS: ContextInput['action'][] = [
  { kind: 'generate', guide: 'G', chapterNumber: 7, template: 'W {n} {guide}' },
  { kind: 'brainstorm', question: 'next?', draft: 'DR', chapterNumber: 7 },
  { kind: 'rewrite', marked: 'M', instruction: 'I', chapterNumber: 7 },
  { kind: 'plan', instruction: 'PI', request: 'PR', chapterNumber: 7 },
];
const plain = (input: ContextInput): ContextInput => ({ ...input, older: undefined, chapters: input.chapters.map((c) => ({ body: c.body })) });
const SYSTEM = 'SP\n\n## Cast\n\n### Mara\nD\n\n## Story notes\nN';

test('with the switch off or absent, every action sends exactly what it sends without summaries', () => {
  for (const action of ACTIONS) {
    const want = buildMessages(plain(base({ action })));
    expect(buildMessages(base({ action }))).toEqual(want);
    expect(buildMessages(base({ action, older: { on: false, full: 5 } }))).toEqual(want);
  }
});

test('six chapters, five in full: chapter 1 goes as its summary at the end of the system message', () => {
  const m = buildMessages(base({ older: { on: true, full: 5 } }));
  expect(m[0]).toEqual({
    role: 'system',
    content: SYSTEM + '\n\n## Earlier chapters, summarised\nChapter 1 is given here as a summary. The chapters after it follow in full.\n\nChapter 1: T1\nS1',
  });
  expect(m.slice(1)).toEqual([
    { role: 'assistant', content: 'C2' },
    { role: 'assistant', content: 'C3' },
    { role: 'assistant', content: 'C4' },
    { role: 'assistant', content: 'C5' },
    { role: 'assistant', content: 'C6' },
    { role: 'user', content: 'W 7 G' },
  ]);
});

test('as many chapters as the window: nothing is summarised', () => {
  const input = base({ chapters: chaptersTo(5), older: { on: true, full: 5 } });
  expect(buildMessages(input)).toEqual(buildMessages(plain(input)));
});

test('an older chapter without a summary is named in the block and sent in full, in order', () => {
  const chapters = [chapter(1), chapter(2, '  '), chapter(3), ...[4, 5, 6, 7, 8].map((n) => chapter(n))];
  const m = buildMessages(base({ chapters, older: { on: true, full: 5 }, action: { kind: 'generate', guide: 'G', chapterNumber: 9, template: 'W' } }));
  expect(m[0]!.content).toEndWith(
    '## Earlier chapters, summarised\nChapters 1 to 3 are given here as summaries. The chapters after them follow in full.\n\nChapter 1: T1\nS1\n\nChapter 2: T2 (given in full below)\n\nChapter 3: T3\nS3',
  );
  expect(m.filter((x) => x.role === 'assistant').map((x) => x.content)).toEqual(['C2', 'C4', 'C5', 'C6', 'C7', 'C8']);
});

test('when no older chapter has a summary the request is the one without the switch', () => {
  const input = base({ chapters: chaptersTo(8).map((c) => ({ ...c, summary: '' })), older: { on: true, full: 5 } });
  expect(buildMessages(input)).toEqual(buildMessages(plain(input)));
  expect(buildMessages(input)[0]!.content).not.toContain(SUMMARIES_HEADING);
});

test('a plan ask carries the summaries inside its one user message, in story order', () => {
  const m = buildMessages(base({ chapters: chaptersTo(7), older: { on: true, full: 5 }, action: { kind: 'plan', instruction: 'PI', request: 'PR', chapterNumber: 8 } }));
  expect(m).toEqual([
    { role: 'system', content: SYSTEM },
    {
      role: 'user',
      content: ['## The story so far\n\n[Summary of Chapter 1: T1]\n\nS1\n\n---\n\n[Summary of Chapter 2: T2]\n\nS2\n\n---\n\nC3\n\n---\n\nC4\n\n---\n\nC5\n\n---\n\nC6\n\n---\n\nC7', '---', 'PI', 'PR', PLAN_REMINDER].join('\n\n'),
    },
  ]);
});

test('a blank title, or one that only repeats the number, prints as Chapter n', () => {
  const chapters = [chapter(1, 'S1', ''), chapter(2, 'S2', 'Chapter 2'), ...[3, 4, 5, 6, 7].map((n) => chapter(n))];
  const sys = buildMessages(base({ chapters, older: { on: true, full: 5 } }))[0]!.content;
  expect(sys).toContain('\n\nChapter 1\nS1\n\nChapter 2\nS2');
});

test('names are filled in a summary and its title, like the notes', () => {
  const chapters = [chapter(1, '{{char}} met {{user}}.', '{{char}} arrives'), ...[2, 3, 4, 5, 6].map((n) => chapter(n))];
  expect(buildMessages(base({ chapters, older: { on: true, full: 5 } }))[0]!.content).toEndWith('Chapter 1: Mara arrives\nMara met Bert.');
});

test('a brainstorm and a rewrite use the same window', () => {
  for (const action of ACTIONS.filter((a) => a.kind === 'brainstorm' || a.kind === 'rewrite')) {
    const m = buildMessages(base({ action, older: { on: true, full: 2 } }));
    expect(m[0]!.content).toContain('Chapters 1 to 4 are given here as summaries.');
    expect(m.filter((x) => x.role === 'assistant' && /^C\d$/.test(x.content)).map((x) => x.content)).toEqual(['C5', 'C6']);
  }
});

test('the estimate drops when long older chapters go as short summaries', () => {
  const chapters = chaptersTo(8).map((c) => ({ ...c, body: 'x'.repeat(4000) }));
  const off = estimateTokens(buildMessages(base({ chapters })));
  const on = estimateTokens(buildMessages(base({ chapters, older: { on: true, full: 5 } })));
  expect(on).toBeLessThan(off - 2500);
});

test('chapterShares: the window, missing summaries, and the fall back to all full', () => {
  const cs = [{ summary: 'a' }, { summary: '' }, { summary: 'c' }, {}, {}];
  expect(chapterShares(cs, undefined)).toEqual(['full', 'full', 'full', 'full', 'full']);
  expect(chapterShares(cs, { on: false, full: 1 })).toEqual(['full', 'full', 'full', 'full', 'full']);
  expect(chapterShares(cs, { on: true, full: 2 })).toEqual(['summary', 'full-missing', 'summary', 'full', 'full']);
  expect(chapterShares(cs, { on: true, full: 4 })).toEqual(['summary', 'full', 'full', 'full', 'full']);
  expect(chapterShares(cs, { on: true, full: 9 })).toEqual(['full', 'full', 'full', 'full', 'full']);
  expect(chapterShares([{ summary: '' }, { summary: 'b' }], { on: true, full: 1 })).toEqual(['full', 'full']);
  expect(chapterShares(cs, { on: true, full: 0 })).toEqual(['summary', 'full-missing', 'summary', 'full-missing', 'full']);
});
