import { expect, test } from 'bun:test';
import { CAST_INSTRUCTION, CAST_LATER_CHAPTERS, buildCastMessages, type CastSuggestInput } from '../src/lib/server/castsuggest/prompts';

const base: CastSuggestInput = {
  editorPrompt: 'You are the editor.',
  cast: { members: [{ name: 'Mara', tags: [], personality: 'A keeper.', looks: '', voice: '', layer: '' }], povName: null },
  userName: 'Bert',
  notes: '## People\n- Mara',
  mode: 'chapter',
  chapters: [{ number: 2, body: 'Chapter two text.' }],
  laterExist: true,
};

const user = (...parts: string[]) => parts.join('\n\n');
const NOTES = '# Story notes (for reference; do not propose changes to them)';

test('chapter mode with later chapters pins the whole request', () => {
  expect(buildCastMessages(base)).toEqual([
    { role: 'system', content: 'You are the editor.\n\n## Cast\n\n### Mara\nA keeper.' },
    { role: 'user', content: user(NOTES + '\n## People\n- Mara', '# Chapter 2\nChapter two text.', CAST_LATER_CHAPTERS, CAST_INSTRUCTION) },
  ]);
});

test('chapter mode without later chapters leaves that sentence out', () => {
  expect(buildCastMessages({ ...base, laterExist: false })[1]).toEqual({
    role: 'user',
    content: user(NOTES + '\n## People\n- Mara', '# Chapter 2\nChapter two text.', CAST_INSTRUCTION),
  });
});

test('distill with empty notes says so and sends every chapter', () => {
  const messages = buildCastMessages({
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
    content: user(NOTES + '\n(none yet)', '# The story so far\n\n## Chapter 1\nOne.\n\n## Chapter 2\nTwo.', CAST_INSTRUCTION),
  });
});

test('the cast block shows each sheet and its story layer, and names are filled in the prompt, the sheets and the notes', () => {
  const messages = buildCastMessages({
    ...base,
    editorPrompt: 'You are {{char}}’s editor, working with {{user}}.',
    cast: { members: [{ name: 'Mara', tags: ['wary'], personality: '{{char}} keeps the ledger.', looks: 'Tall.', voice: 'Dry.', layer: 'Trusts {{user}}.' }], povName: null },
    notes: '{{user}} knows what {{char}} did.',
    laterExist: false,
  });
  expect(messages[0]!.content).toBe(
    'You are Mara’s editor, working with Bert.\n\n## Cast\n\n### Mara\nTraits: wary\nMara keeps the ledger.\nLooks: Tall.\nVoice: Dry.\nIn this story: Trusts Bert.',
  );
  expect(messages[1]!.content).toContain(NOTES + '\nBert knows what Mara did.');
});

test('a blank editor prompt and an empty cast leave the system message empty', () => {
  const messages = buildCastMessages({ ...base, editorPrompt: ' ', cast: { members: [], povName: null } });
  expect(messages[0]).toEqual({ role: 'system', content: '' });
});

test('the instruction holds the routing rule, the three ops, the exact-quote rule and the reply form', () => {
  for (const part of [
    'lasting change to body and looks',
    'what she knows and believes here',
    'Do not reword what is still right',
    'Quote existing text exactly as shown',
    'Do not repeat what the story notes already say',
    '- add:',
    '- replace:',
    '- remove:',
    '{"suggestions":[{"character":"<name as in the cast>","field":"personality|looks|voice|story","op":"add|replace|remove","old":"<the existing passage, for replace and remove>","new":"<the new text, for add and replace>","reason":"<one sentence>","chapter":<number of the chapter that shows it>}]}',
    '{"suggestions":[]}',
  ])
    expect(CAST_INSTRUCTION).toContain(part);
});
