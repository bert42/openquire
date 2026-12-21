import { expect, test } from 'bun:test';
import { runningLine, standingLine, workspaceLine } from '../src/lib/text/summaries';

const s = (over: Partial<Parameters<typeof standingLine>[0]>) => ({ on: true, full: 5, total: 18, older: 13, summarised: 9, missing: 4, ...over });

test('standingLine', () => {
  expect(standingLine(s({}))).toBe('13 older chapters: 9 summarised, 4 not yet');
  expect(standingLine(s({ summarised: 13, missing: 0 }))).toBe('13 older chapters, all summarised');
  expect(standingLine(s({ total: 6, older: 1, summarised: 1, missing: 0 }))).toBe('1 older chapter, summarised');
  expect(standingLine(s({ total: 6, older: 1, summarised: 0, missing: 1 }))).toBe('1 older chapter: 0 summarised, 1 not yet');
  expect(standingLine(s({ total: 4, older: 0, summarised: 0, missing: 0 }))).toBe('No older chapters yet: the story has 5 or fewer.');
});

test('workspaceLine', () => {
  expect(workspaceLine(s({ summarised: 13, missing: 0 }))).toBe('Chapters 1–13 as summaries, 14–18 in full');
  expect(workspaceLine(s({ summarised: 11, missing: 2 }))).toBe('Chapters 1–13 as summaries, 14–18 in full · 2 have no summary and go in full');
  expect(workspaceLine(s({ summarised: 12, missing: 1 }))).toBe('Chapters 1–13 as summaries, 14–18 in full · 1 has no summary and goes in full');
  expect(workspaceLine(s({ total: 6, older: 1, summarised: 1, missing: 0 }))).toBe('Chapter 1 as a summary, 2–6 in full');
  expect(workspaceLine(s({ full: 1, total: 3, older: 2, summarised: 2, missing: 0 }))).toBe('Chapters 1–2 as summaries, 3 in full');
  expect(workspaceLine(s({ on: false }))).toBeNull();
  expect(workspaceLine(s({ summarised: 0, missing: 13 }))).toBeNull();
});

test('runningLine', () => {
  expect(runningLine({ chapterNumber: 7, chain: true, left: 3 })).toBe('Summarising chapter 7… 3 more after it.');
  expect(runningLine({ chapterNumber: 7, chain: true, left: 0 })).toBe('Summarising chapter 7…');
  expect(runningLine({ chapterNumber: 7, chain: false, left: 3 })).toBe('Summarising chapter 7…');
});
