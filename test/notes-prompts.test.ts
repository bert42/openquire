import { expect, test } from 'bun:test';
import { LATER_CHAPTERS, NOTES_INSTRUCTION, buildNotesMessages, type NotesInput } from '../src/lib/server/notes/prompts';

const base: NotesInput = {
  editorPrompt: 'You are the editor.',
  cast: { members: [{ name: 'Mara', tags: [], personality: 'A keeper.', looks: '', voice: '', layer: '' }], povName: null },
  userName: 'Bert',
  notes: '## People\n- Mara',
  mode: 'chapter',
  chapters: [{ number: 2, body: 'Chapter two text.' }],
  laterExist: true,
};

const user = (...parts: string[]) => parts.join('\n\n');

test('chapter mode with later chapters pins the whole request', () => {
  expect(buildNotesMessages(base)).toEqual([
    { role: 'system', content: 'You are the editor.\n\n## Cast\n\n### Mara\nA keeper.' },
    {
      role: 'user',
      content: user('# Story notes as they are now\n## People\n- Mara', '# Chapter 2\nChapter two text.', LATER_CHAPTERS, NOTES_INSTRUCTION),
    },
  ]);
});

test('chapter mode without later chapters leaves that sentence out', () => {
  expect(buildNotesMessages({ ...base, laterExist: false })[1]).toEqual({
    role: 'user',
    content: user('# Story notes as they are now\n## People\n- Mara', '# Chapter 2\nChapter two text.', NOTES_INSTRUCTION),
  });
});

test('distill with empty notes says so and sends every chapter', () => {
  const messages = buildNotesMessages({
    ...base,
    notes: '  ',
    mode: 'distill',
    chapters: [
      { number: 1, body: 'One.' },
      { number: 2, body: 'Two.' },
    ],
    laterExist: false,
  });
  expect(messages[1]).toEqual({
    role: 'user',
    content: user('# Story notes as they are now\n(none yet)', '# The story so far\n\n## Chapter 1\nOne.\n\n## Chapter 2\nTwo.', NOTES_INSTRUCTION),
  });
});

test('names are filled in the prompt, the character and the notes; blank parts are left out', () => {
  const messages = buildNotesMessages({
    ...base,
    editorPrompt: 'You are {{char}}’s editor, working with {{user}}.',
    cast: { members: [{ name: 'Mara', tags: [], personality: '', looks: '', voice: '', layer: '' }], povName: null },
    userName: 'Bert',
    notes: '{{user}} keeps the ledger that {{char}} kept.',
    mode: 'distill',
    chapters: [{ number: 1, body: 'One.' }],
    laterExist: false,
  });
  expect(messages[0]).toEqual({ role: 'system', content: 'You are Mara’s editor, working with Bert.\n\n## Cast\n\n### Mara' });
  expect((messages[1]!.content as string).startsWith('# Story notes as they are now\nBert keeps the ledger that Mara kept.')).toBe(true);
});

test('a notes run sends the cast block but never the point of view', () => {
  const system = buildNotesMessages({ ...base, cast: { members: [{ name: 'Mara', tags: [], personality: 'A keeper.', looks: '', voice: '', layer: '' }, { name: 'Ben', tags: [], personality: '', looks: '', voice: '', layer: '' }], povName: 'Ben' } })[0]!.content as string;
  expect(system).toContain('## Cast\n\n### Mara\nA keeper.\n\n### Ben');
  expect(system).not.toContain('## Point of view');
});
