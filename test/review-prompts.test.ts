import { expect, test } from 'bun:test';
import { CHECK_INSTRUCTION, NOTES_ARE_LATEST, buildCheckMessages, type CheckInput } from '../src/lib/server/review/prompts';

const base = (over: Partial<CheckInput> = {}): CheckInput => ({
  editorPrompt: 'Edit {{char}} for {{user}}.',
  cast: { members: [{ name: 'Mara', tags: [], personality: '{{char}} keeps the light.', looks: '', voice: '', layer: '' }], povName: null },
  notes: 'The lamp is out, {{user}}.',
  userName: 'Ada',
  earlier: [
    { number: 1, body: 'C1 body' },
    { number: 2, body: 'C2 body' },
  ],
  chapterNumber: 3,
  isLatest: true,
  text: 'First paragraph.\n\n\nSecond paragraph.',
  kept: [{ quote: 'Second', title: 'Odd word' }],
  ...over,
});

test('CHECK_INSTRUCTION asks for the JSON reply and names the five categories', () => {
  expect(CHECK_INSTRUCTION).toContain('{"findings":[{"paragraph":');
  for (const c of ['physical_state', 'count', 'voice', 'continuity', 'other']) expect(CHECK_INSTRUCTION).toContain(c);
  expect(NOTES_ARE_LATEST).toBe('The story notes describe the story as of its latest chapter. The chapter you are checking is earlier, so later developments in the notes are not contradictions.');
});

test('a next-chapter draft with two earlier chapters and one kept finding', () => {
  expect(buildCheckMessages(base())).toEqual([
    { role: 'system', content: 'Edit Mara for Ada.\n\n## Cast\n\n### Mara\nMara keeps the light.\n\n## Story notes\nThe lamp is out, Ada.' },
    {
      role: 'user',
      content:
        '# Earlier chapters\n\n## Chapter 1\nC1 body\n\n## Chapter 2\nC2 body\n\n' +
        '# Chapter 3: the text to check\n[1] First paragraph.\n\n[2] Second paragraph.\n\n' +
        '# Accepted by the author (do not report)\n- "Second" (Odd word)\n\n' +
        CHECK_INSTRUCTION,
    },
  ]);
});

test('a rework of chapter 1 of 3: no earlier section, the notes sentence present', () => {
  expect(buildCheckMessages(base({ earlier: [], chapterNumber: 1, isLatest: false, kept: [] }))).toEqual([
    { role: 'system', content: 'Edit Mara for Ada.\n\n## Cast\n\n### Mara\nMara keeps the light.\n\n## Story notes\nThe lamp is out, Ada.\n\n' + NOTES_ARE_LATEST },
    { role: 'user', content: '# Chapter 1: the text to check\n[1] First paragraph.\n\n[2] Second paragraph.\n\n' + CHECK_INSTRUCTION },
  ]);
});

test('blank notes and description are left out', () => {
  expect(buildCheckMessages(base({ notes: ' \n', cast: { members: [{ name: 'Mara', tags: [], personality: '', looks: '', voice: '', layer: '' }], povName: null }, earlier: [], kept: [] }))).toEqual([
    { role: 'system', content: 'Edit Mara for Ada.\n\n## Cast\n\n### Mara' },
    { role: 'user', content: '# Chapter 3: the text to check\n[1] First paragraph.\n\n[2] Second paragraph.\n\n' + CHECK_INSTRUCTION },
  ]);
});

test('a check sends the cast block but never the point of view', () => {
  const cast = { members: [{ name: 'Mara', tags: [], personality: 'A keeper.', looks: '', voice: '', layer: '' }, { name: 'Ben', tags: [], personality: '', looks: '', voice: '', layer: '' }], povName: 'Ben' };
  const system = buildCheckMessages(base({ cast }))[0]!.content as string;
  expect(system).toContain('## Cast\n\n### Mara\nA keeper.\n\n### Ben');
  expect(system).not.toContain('## Point of view');
});
