import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';
import { saveStoryField } from '../src/lib/server/services';
import { stories } from '../src/lib/server/stories/repo';
import { buildMessages, type ContextInput } from '../src/lib/server/workbench/context';
import { workbenchState } from '../src/lib/server/workbench/actions';
import { BANNED_MAX, bannedInstruction, bannedLine, bannedProblem, findBanned, parseBanned } from '../src/lib/text/banned';
import { testDb } from './helpers/db';

const OWNER = 1;

test('the list is one phrase per line: trimmed, spaces collapsed, blanks and repeats dropped', () => {
  expect(parseBanned('  barely above a   whisper \r\n\nTapestry\ntapestry\n  \nozone')).toEqual(['barely above a whisper', 'Tapestry', 'ozone']);
  expect(parseBanned('')).toEqual([]);
});

test('a list over its limits is refused with a sentence', () => {
  expect(bannedProblem('a\nb')).toBeNull();
  expect(bannedProblem(Array.from({ length: BANNED_MAX + 1 }, (_, i) => `p${i}`).join('\n'))).toBe('A story can have 100 banned phrases at most; this list has 101.');
  expect(bannedProblem('x'.repeat(81))).toBe(`A banned phrase can be 80 characters at most. Shorten the one starting "${'x'.repeat(30)}…".`);
  expect(bannedProblem('x'.repeat(80))).toBeNull();
});

test('phrases are found whole-word, in any case, across any spacing and either apostrophe', () => {
  const text = 'Her voice was Barely above\na  whisper. Never. Ever! She couldn’t help it; a tapestry of tapestries.';
  const hits = findBanned(text, ['barely above a whisper', 'ever', "couldn't help", 'tapestry']);
  expect(hits.map((h) => [text.slice(h.start, h.end), h.phrase])).toEqual([
    ['Barely above\na  whisper', 'barely above a whisper'],
    ['Ever', 'ever'],
    ['couldn’t help', "couldn't help"],
    ['tapestry', 'tapestry'],
  ]);
  expect(findBanned('nothing here', ['ever'])).toEqual([]);
  expect(findBanned('anything', [])).toEqual([]);
});

test('where two phrases overlap the longer one is kept; punctuation and regex characters are taken literally', () => {
  expect(findBanned('a shiver ran down her spine', ['shiver', 'shiver ran down her spine']).map((h) => h.phrase)).toEqual(['shiver ran down her spine']);
  expect(findBanned('What (if)? He said... well.', ['(if)?', '...']).map((h) => h.phrase)).toEqual(['(if)?', '...']);
  expect(findBanned('Élan and élan, not élancé', ['élan']).length).toBe(2);
});

test('the line counts the hits and names each phrase once', () => {
  expect(bannedLine([])).toBeNull();
  expect(bannedLine(findBanned('a tapestry', ['tapestry']))).toBe('1 banned phrase found: “tapestry”.');
  expect(bannedLine(findBanned('ozone, a tapestry, ozone', ['tapestry', 'ozone']))).toBe('3 banned phrases found: “ozone” (2), “tapestry”.');
});

const base = (over: Partial<ContextInput> = {}): ContextInput => ({
  title: '',
  writerPrompt: 'SP',
  premise: '',
  cast: { members: [], povName: null },
  notes: '',
  planned: [],
  userName: 'Bert',
  brainstormInstruction: 'BI',
  chapters: [{ body: 'C1' }],
  action: { kind: 'generate', guide: 'G', chapterNumber: 2, template: 'W {n} {guide}' },
  ...over,
});
const INSTRUCTION = 'Never use any of these words or phrases in the text you write, in any capitalisation. Say it another way:\n- ozone\n- a tapestry of';

test('a draft request and a rewrite carry the list as a system message just before the last message', () => {
  expect(bannedInstruction(['ozone', 'a tapestry of'])).toBe(INSTRUCTION);
  expect(bannedInstruction([])).toBe('');
  const banned = ['ozone', 'a tapestry of'];
  const draft = buildMessages(base({ banned }));
  expect(draft.map((m) => m.role)).toEqual(['system', 'assistant', 'system', 'user']);
  expect(draft[2]).toEqual({ role: 'system', content: INSTRUCTION });
  expect(draft[3]!.content).toBe('W 2 G');
  const rewrite = buildMessages(base({ banned, action: { kind: 'rewrite', marked: 'M', instruction: 'I', chapterNumber: 2 } }));
  expect(rewrite.map((m) => m.role)).toEqual(['system', 'assistant', 'system', 'user']);
  expect(rewrite[2]!.content).toBe(INSTRUCTION);
});

test('a brainstorm and a plan ask never carry the list, and an empty list changes nothing', () => {
  const banned = ['ozone'];
  for (const action of [
    { kind: 'brainstorm', question: 'q', draft: null, chapterNumber: 2 },
    { kind: 'plan', instruction: 'PI', request: 'PR', chapterNumber: 2 },
  ] as ContextInput['action'][]) {
    expect(buildMessages(base({ action, banned }))).toEqual(buildMessages(base({ action })));
  }
  expect(buildMessages(base({ banned: [] }))).toEqual(buildMessages(base()));
});

test('migration 26 adds the column, empty for the stories there are', () => {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 25));
  db.query("INSERT INTO stories (id, title, generate_template, owner_id) VALUES (1, 'Tide', 'g', 1)").run();
  migrate(db);
  expect((db.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(27);
  expect(db.query('SELECT banned_phrases FROM stories WHERE id = 1').get()).toEqual({ banned_phrases: '' });
  db.close();
});

test('the list saves as typed, is refused over its limits, and reaches the workbench state', () => {
  const db = testDb();
  const id = stories.create(db, OWNER, { title: 'T', newCharacters: ['Mara'] });
  expect(workbenchState(db, OWNER, id)!.sent.banned).toBe(0);
  saveStoryField(db, OWNER, id, 'banned_phrases', 'ozone\n\n  Tapestry ');
  expect(stories.byId(db, id)!.banned_phrases).toBe('ozone\n\n  Tapestry ');
  expect(workbenchState(db, OWNER, id)!.sent.banned).toBe(2);
  expect(() => saveStoryField(db, OWNER, id, 'banned_phrases', 'y'.repeat(81))).toThrow('A banned phrase can be 80 characters at most.');
  expect(stories.byId(db, id)!.banned_phrases).toBe('ozone\n\n  Tapestry ');
  expect(() => saveStoryField(db, OWNER + 1, id, 'banned_phrases', 'x')).toThrow();
});
