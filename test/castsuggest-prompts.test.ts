import { expect, test } from 'bun:test';
import { CAST_EMPTY, CAST_EARLIER_PEOPLE, CAST_EARLIER_PROPOSED, CAST_INSTRUCTION, CAST_LIBRARY_HEADING, CAST_LATER_CHAPTERS, buildCastMessages, type CastSuggestInput } from '../src/lib/server/castsuggest/prompts';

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

test('a part of a story read in parts names its chapters and lists what the earlier parts proposed', () => {
  const part = buildCastMessages({
    ...base,
    mode: 'distill',
    chapters: [
      { number: 4, body: 'Four.' },
      { number: 5, body: 'Five.' },
    ],
    laterExist: true,
    partial: true,
    earlier: [{ character: 'Mara', field: 'looks', op: 'add', old: '', new: 'A scar.' }],
  });
  expect(part[1]!.content).toBe(
    user(
      NOTES + '\n## People\n- Mara',
      '# Chapters 4 to 5 of the story\n\n## Chapter 4\nFour.\n\n## Chapter 5\nFive.',
      `# Already proposed from the earlier chapters\n${CAST_EARLIER_PROPOSED}\n{"character":"Mara","field":"looks","op":"add","old":"","new":"A scar."}`,
      CAST_LATER_CHAPTERS,
      CAST_INSTRUCTION,
    ),
  );
  // the first part has nothing earlier to list
  expect(buildCastMessages({ ...base, mode: 'distill', partial: true, earlier: [] })[1]!.content).not.toContain('# Already proposed');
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
    '{"suggestions":[{"character":"<name as in the cast>","field":"personality|looks|voice|story","op":"add|replace|remove","old":"<the existing passage, for replace and remove>","new":"<the new text, for add and replace>","reason":"<one sentence>","chapter":<number of the chapter that shows it>}],"people":[{"name":"<name>","personality":"","looks":"","voice":"","story":"","reason":"<one sentence>","chapter":<number of the chapter they first appear in>}]}',
    '{"suggestions":[],"people":[]}',
    'under "people"',
    'never invent',
  ])
    expect(CAST_INSTRUCTION).toContain(part);
});

test('the library names outside the cast are listed after the chapters, and an empty list is left out', () => {
  expect(buildCastMessages({ ...base, laterExist: false, library: ['Tom Reed', 'Ada'] })[1]!.content).toBe(
    user(NOTES + '\n## People\n- Mara', '# Chapter 2\nChapter two text.', `${CAST_LIBRARY_HEADING}\n- Tom Reed\n- Ada`, CAST_INSTRUCTION),
  );
  expect(buildCastMessages({ ...base, library: [] })[1]!.content).not.toContain(CAST_LIBRARY_HEADING);
});

test('an empty cast sends no cast block and says that everyone in the chapters is missing from it', () => {
  const messages = buildCastMessages({ ...base, cast: { members: [], povName: null } });
  expect(messages[0]).toEqual({ role: 'system', content: 'You are the editor.' });
  expect(messages[1]!.content).toBe(user(NOTES + '\n## People\n- Mara', '# Chapter 2\nChapter two text.', CAST_EMPTY, CAST_LATER_CHAPTERS, CAST_INSTRUCTION));
  expect(buildCastMessages(base)[1]!.content).not.toContain(CAST_EMPTY);
});

test('a later part lists the people the earlier parts proposed', () => {
  const part = buildCastMessages({ ...base, mode: 'distill', partial: true, laterExist: false, earlier: [], earlierPeople: ['Tom Reed', 'Ada'] });
  expect(part[1]!.content).toContain(`\n\n${CAST_EARLIER_PEOPLE}\n- Tom Reed\n- Ada\n\n`);
  expect(buildCastMessages({ ...base, mode: 'distill', partial: true, earlierPeople: [] })[1]!.content).not.toContain(CAST_EARLIER_PEOPLE);
});
