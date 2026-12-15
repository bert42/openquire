import { expect, test } from 'bun:test';
import { budget, buildMessages, estimateTokens, PLAN_REMINDER, REWRITE_TEMPLATE, type ContextInput } from '../src/lib/server/workbench/context';

const member = (over: Record<string, unknown> = {}) => ({ name: 'Mara', tags: [] as string[], personality: 'D', looks: '', voice: '', layer: '', ...over });
const base = (over: Partial<ContextInput> = {}): ContextInput => ({
  title: '',
  writerPrompt: 'SP',
  premise: '',
  cast: { members: [member()], povName: null },
  notes: 'N',
  planned: [],
  userName: 'Bert',
  brainstormInstruction: 'BI',
  chapters: [{ body: 'C1' }, { body: 'C2' }],
  action: { kind: 'brainstorm', question: 'next?', draft: 'DR', chapterNumber: 3 },
  ...over,
});

test('full brainstorm order and roles: no earlier turns, the question last', () => {
  const m = buildMessages(base());
  expect(m).toEqual([
    { role: 'system', content: 'SP\n\n## Cast\n\n### Mara\nD\n\n## Story notes\nN' },
    { role: 'assistant', content: 'C1' },
    { role: 'assistant', content: 'C2' },
    { role: 'assistant', content: '[Current draft of Chapter 3]\n\nDR' },
    { role: 'system', content: 'BI' },
    { role: 'user', content: 'next?' },
  ]);
});

test('brainstorm without a draft omits the draft message', () => {
  const m = buildMessages(base({ action: { kind: 'brainstorm', question: 'hi', draft: null, chapterNumber: 3 } }));
  expect(m.some((x) => x.content.startsWith('[Current draft'))).toBe(false);
  expect(m.at(-1)).toEqual({ role: 'user', content: 'hi' });
  expect(m.at(-2)).toEqual({ role: 'system', content: 'BI' });
});

test('generate requests carry no brainstorm instruction', () => {
  const m = buildMessages(base({ action: { kind: 'generate', guide: 'G', chapterNumber: 3, template: 'W {guide}' } }));
  expect(m.filter((x) => x.role === 'system')).toHaveLength(1);
  expect(m.some((x) => x.content === 'BI')).toBe(false);
});

test('an empty or blank brainstorm instruction is omitted', () => {
  for (const bi of ['', '  \n ']) {
    const m = buildMessages(base({ brainstormInstruction: bi }));
    expect(m.filter((x) => x.role === 'system')).toHaveLength(1);
    expect(m.at(-1)).toEqual({ role: 'user', content: 'next?' });
    expect(m.at(-2)?.role).toBe('assistant');
  }
});

test('{{char}} and {{user}} (and <BOT>/<USER>) are substituted case-insensitively everywhere a prompt is built', () => {
  const m = buildMessages(base({
    writerPrompt: 'You are {{char}}. Help {{User}}.',
    cast: { members: [member({ personality: '<BOT> likes <user>' })], povName: null },
    notes: '{{CHAR}} meets {{user}}',
    brainstormInstruction: "{{char}}'s co-author talks to {{user}}",
    action: { kind: 'brainstorm', question: 'ask {{char}}', draft: null, chapterNumber: 1 },
  }));
  expect(m[0]!.content).toBe('You are Mara. Help Bert.\n\n## Cast\n\n### Mara\nMara likes Bert\n\n## Story notes\nMara meets Bert');
  expect(m.at(-2)).toEqual({ role: 'system', content: "Mara's co-author talks to Bert" });
  // the question is the author's own words and is not touched
  expect(m.at(-1)!.content).toBe('ask {{char}}');
  const g = buildMessages(base({ action: { kind: 'generate', guide: 'keep {{char}} here', chapterNumber: 2, template: '{{char}} writes {n} for {{user}}: {guide}' } }));
  expect(g.at(-1)!.content).toBe('Mara writes 2 for Bert: keep {{char}} here');
});

test('substituted names are not expanded again', () => {
  const m = buildMessages(base({ writerPrompt: '{{char}}', cast: { members: [member({ name: '{{user}}', personality: '' })], povName: null }, notes: '' }));
  expect(m[0]!.content).toBe('{{user}}\n\n## Cast\n\n### {{user}}');
});

test('empty parts are omitted from the system message', () => {
  const onlyNotes = buildMessages(base({ writerPrompt: '  ', cast: { members: [], povName: null }, notes: ' N ' }));
  expect(onlyNotes[0]).toEqual({ role: 'system', content: '## Story notes\nN' });

  const onlyPrompt = buildMessages(base({ writerPrompt: 'SP', cast: { members: [], povName: null }, notes: '' }));
  expect(onlyPrompt[0]).toEqual({ role: 'system', content: 'SP' });
});

test('no system message when every part is empty', () => {
  const m = buildMessages(base({ writerPrompt: '', cast: { members: [], povName: null }, notes: '', brainstormInstruction: '' }));
  expect(m.some((x) => x.role === 'system')).toBe(false);
  expect(m[0]).toEqual({ role: 'assistant', content: 'C1' });
});

test('generate fills template, never includes a draft', () => {
  const m = buildMessages(base({
    chapters: [],
    action: { kind: 'generate', guide: 'G', chapterNumber: 7, template: 'Write {n}: {guide} ({n})' },
  }));
  expect(m.at(-1)).toEqual({ role: 'user', content: 'Write 7: G (7)' });
  expect(m.some((x) => x.content.includes('[Current draft'))).toBe(false);
});

test('generate template placeholders are substituted in one pass', () => {
  const m = buildMessages(base({
    action: { kind: 'generate', guide: '{n} and $& stay literal', chapterNumber: 2, template: '{guide}|{n}' },
  }));
  expect(m.at(-1)?.content).toBe('{n} and $& stay literal|2');
});

test('estimateTokens rounds up chars/4', () => {
  expect(estimateTokens([{ role: 'user', content: 'abcde' }])).toBe(2);
  expect(estimateTokens([{ role: 'user', content: 'abcd' }, { role: 'assistant', content: 'ef' }])).toBe(2);
  expect(estimateTokens([])).toBe(0);
});

test('budget warns at 85%', () => {
  expect(budget(85, 100)).toEqual({ estimate: 85, limit: 100, warn: true });
  expect(budget(84, 100).warn).toBe(false);
  expect(budget(10, null)).toEqual({ estimate: 10, limit: null, warn: false });
});

test('a rewrite request fills the fixed template in one pass, without a brainstorm instruction or name filling', () => {
  const m = buildMessages(base({ action: { kind: 'rewrite', marked: 'a {instruction} {{char}} $&', instruction: 'keep {n}', chapterNumber: 4 } }));
  expect(m.slice(0, 3)).toEqual([
    { role: 'system', content: 'SP\n\n## Cast\n\n### Mara\nD\n\n## Story notes\nN' },
    { role: 'assistant', content: 'C1' },
    { role: 'assistant', content: 'C2' },
  ]);
  expect(m).toHaveLength(4);
  expect(m[3]).toEqual({
    role: 'user',
    content: REWRITE_TEMPLATE.split('{n}').join('4').split('{instruction}').join('keep {n}').replace('{marked}', () => 'a {instruction} {{char}} $&'),
  });
  const blank = buildMessages(base({ action: { kind: 'rewrite', marked: 'M', instruction: ' ', chapterNumber: 4 } }));
  expect(blank.at(-1)!.content).toContain('What to change: Rewrite this part so it reads better, changing no facts.\n\n');
});


test('the cast block lists traits, personality, looks, voice and the story layer, then the point of view', () => {
  const m = buildMessages(base({
    cast: {
      members: [member(), member({ name: 'Ben', tags: ['kind', 'tired'], personality: 'B', looks: 'Tall.', voice: 'low', layer: 'An old friend' })],
      povName: 'Mara',
    },
  }));
  expect(m[0]!.content).toBe(
    'SP\n\n## Cast\n\n### Mara\nD\n\n### Ben\nTraits: kind, tired\nB\nLooks: Tall.\nVoice: low\nIn this story: An old friend\n\n## Point of view\nWrite from Mara\'s point of view: only what Mara perceives, thinks and knows.\n\n## Story notes\nN',
  );
});

test('the premise sits after the writer prompt and before the cast; blank adds nothing; names are filled', () => {
  const withPremise = buildMessages(base({ writerPrompt: 'SP', premise: '{{char}} guards {{user}} from the fog.' }));
  expect(withPremise[0]!.content).toBe('SP\n\n## What this story is\nMara guards Bert from the fog.\n\n## Cast\n\n### Mara\nD\n\n## Story notes\nN');
  const blank = buildMessages(base({ premise: '  \n ' }));
  expect(blank[0]!.content).toBe('SP\n\n## Cast\n\n### Mara\nD\n\n## Story notes\nN');
  const generate = buildMessages(base({ premise: 'A story of fog.', action: { kind: 'generate', guide: 'G', chapterNumber: 3, template: 'W {guide}' } }));
  expect(generate[0]!.content).toContain('## What this story is\nA story of fog.');
  const rewrite = buildMessages(base({ premise: 'A story of fog.', action: { kind: 'rewrite', marked: 'M', instruction: 'I', chapterNumber: 2 } }));
  expect(rewrite[0]!.content).toContain('## What this story is\nA story of fog.');
});

test('the story title is a short line after the writer prompt, before the premise, in every kind of request', () => {
  const kinds: ContextInput['action'][] = [
    { kind: 'brainstorm', question: 'ideas?', draft: null, chapterNumber: 1 },
    { kind: 'generate', guide: 'G', chapterNumber: 1, template: 'W {guide}' },
    { kind: 'plan', instruction: 'PI', request: 'R', chapterNumber: 1 },
    { kind: 'rewrite', marked: 'M', instruction: 'I', chapterNumber: 1 },
  ];
  for (const action of kinds) {
    const m = buildMessages(base({ title: '  The first exile ', premise: 'Fog.', action }));
    expect(m[0]!.content).toBe('SP\n\nStory title: The first exile\n\n## What this story is\nFog.\n\n## Cast\n\n### Mara\nD\n\n## Story notes\nN');
  }
  // with nothing else in the system message the title still goes
  const alone = buildMessages(base({ title: 'Ash', writerPrompt: '', cast: { members: [], povName: null }, notes: '' }));
  expect(alone[0]).toEqual({ role: 'system', content: 'Story title: Ash' });
});

test('a blank or untitled story title is not sent', () => {
  for (const title of ['', '   ', 'Untitled', 'untitled story', ' Untitled Story ']) {
    const m = buildMessages(base({ title }));
    expect(m[0]!.content).not.toContain('Story title');
  }
});

test('planned chapters follow the notes for a brainstorm, numbered on from the written chapters, and are absent from a generate and a rewrite', () => {
  const planned = [
    { title: 'The device', beats: ['she is shown it'] },
    { title: '', beats: ['a false kindness'] },
  ];
  const brainstorm = buildMessages(base({ chapters: [{ body: 'C1' }, { body: 'C2' }, { body: 'C3' }], planned }));
  expect(brainstorm[0]!.content.endsWith('## Planned ahead\nChapter 4: The device\n- she is shown it\n\nChapter 5\n- a false kindness')).toBe(true);
  const generate = buildMessages(base({ planned, action: { kind: 'generate', guide: 'G', chapterNumber: 4, template: 'W {guide}' } }));
  expect(generate[0]!.content).not.toContain('Planned ahead');
  const rewrite = buildMessages(base({ planned, action: { kind: 'rewrite', marked: 'M', instruction: 'I', chapterNumber: 3 } }));
  expect(rewrite[0]!.content).not.toContain('Planned ahead');
});

test('a plan action is the full system message and one user message: the story so far, the fixed instruction, the request and the reminder', () => {
  const m = buildMessages(
    base({
      premise: 'Fog.',
      planned: [{ title: 'The device', beats: ['she is shown it'] }],
      chapters: [{ body: 'C1' }, { body: 'C2' }],
      action: { kind: 'plan', instruction: 'PLAN INSTRUCTION', request: 'Where next?', chapterNumber: 3 },
    }),
  );
  expect(m[0]).toEqual({ role: 'system', content: 'SP\n\n## What this story is\nFog.\n\n## Cast\n\n### Mara\nD\n\n## Story notes\nN\n\n## Planned ahead\nChapter 3: The device\n- she is shown it' });
  expect(m).toHaveLength(2);
  expect(m.some((x) => x.role === 'assistant')).toBe(false); // chapters as the model's own replies make it write the next chapter
  expect(m[1]).toEqual({ role: 'user', content: `## The story so far\n\nC1\n\n---\n\nC2\n\n---\n\nPLAN INSTRUCTION\n\nWhere next?\n\n${PLAN_REMINDER}` });
  const empty = buildMessages(base({ chapters: [], action: { kind: 'plan', instruction: 'PLAN INSTRUCTION', request: 'Where next?', chapterNumber: 1 } }));
  expect(empty.at(-1)).toEqual({ role: 'user', content: `PLAN INSTRUCTION\n\nWhere next?\n\n${PLAN_REMINDER}` });
});
