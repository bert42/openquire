import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections } from '../src/lib/server/connections/repo';
import { createData } from '../src/lib/server/data';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import { editorSettings, writerSettings } from '../src/lib/server/models/settings';
import { startNotesRun } from '../src/lib/server/notes/runs';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import * as storymap from '../src/lib/server/storymap/actions';
import { buildMapMessages, buildThemesMessages, MAP_INSTRUCTION, PEOPLE_INSTRUCTION, THEMES_INSTRUCTION } from '../src/lib/server/storymap/prompts';
import { liveMap, themesFingerprint, themesDue } from '../src/lib/server/storymap/runs';
import { fingerprint } from '../src/lib/server/summaries/runs';
import { abortGeneration, getGeneration, liveRuns, subscribe } from '../src/lib/server/workbench/generations';
import { mapStandingLine } from '../src/lib/text/story-map';
import { testDb } from './helpers/db';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';

setDefaultTimeout(20_000);

const ENV: Record<string, string | undefined> = {};
const OWNER = LOCAL_OWNER_ID;
const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const chunk = (content: string) => ({ choices: [{ delta: { content } }] });
const streamed = (text: string): MockReply => ({ stream: [chunk(text), { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } }, '[DONE]'] });
const slow = (text: string, ms = 400): MockReply => ({ stream: [{ delayMs: ms }, chunk(text), '[DONE]'] });
const failing: MockReply = { status: 500, json: { error: { message: 'the model fell over' } } };

/** The chapter number a map request is about, read from its user message. */
const numberOf = (body: any): number => Number(/# Chapter (\d+)/.exec(body.messages.at(-1).content)![1]);

/** The default facts the mock model answers for a chapter. */
const factsReply = (chapter: number) =>
  streamed(
    JSON.stringify({
      tension: (chapter % 10) + 1,
      mood: 'tense',
      place: `Place ${chapter}`,
      event: `Event of chapter ${chapter}.`,
      people: ['Jorren', `Guest ${chapter}`, 'Mara'],
    }),
  );

/**
 * A story of n chapters with a mock model: the editor answers a map request by chapter (factsReply unless reply gives
 * something else) and a themes request with one theme over chapters 1 and 2 unless themes gives something else.
 */
function setup(
  n = 3,
  opts: { reply?: (chapter: number) => MockReply | undefined; themes?: () => MockReply | undefined; editor?: boolean } = {},
) {
  const seen: any[] = [];
  const m = startMockOpenAI({
    chat: (body) => {
      seen.push(body);
      const system = String(body.messages[0].content);
      if (system.includes(MAP_INSTRUCTION)) {
        const chapter = numberOf(body);
        return opts.reply?.(chapter) ?? factsReply(chapter);
      }
      if (system.includes(THEMES_INSTRUCTION)) {
        return opts.themes?.() ?? streamed(JSON.stringify({ themes: [{ name: 'First stretch', from: 1, to: 2 }] }));
      }
      return streamed('{"suggestions":[]}');
    },
  });
  stops.push(m.stop);
  const db = testDb();
  const storyId = stories.create(db, OWNER, { title: 'The Salt Road', newCharacters: ['Mara', 'Ewan'] });
  const ids = Array.from({ length: n }, (_, i) => chapters.add(db, storyId, `# Night ${i + 1}\n\nText of chapter ${i + 1}.`, 'generated').id);
  const cid = connections.save(db, { name: 'Mock', baseUrl: m.url });
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: cid, model: 'writer-model' });
  if (opts.editor !== false) editorSettings.update(db, editorSettings.global(db).id, { connection_id: cid, model: 'editor-model', context_length: 1000, max_tokens: 8000 });
  return { db, storyId, ids, seen };
}

/** Resolves once the generation has ended (its onEnd has run by then). */
function ended(db: Database, id: number): Promise<string> {
  return new Promise((resolve) => {
    const row = getGeneration(db, id)!;
    if (!['pending', 'streaming'].includes(row.status)) return resolve(row.status);
    subscribe(db, id, { onDelta() {}, onEnd: (s) => resolve(s) });
  });
}

/** Resolves once the story has no live map run. */
async function settled(db: Database, storyId: number): Promise<void> {
  for (let i = 0; i < 600 && liveMap(db, storyId) !== null; i++) await new Promise((r) => setTimeout(r, 10));
}

/** Resolves once the test's condition holds (or fails after a few seconds). */
async function until(check: () => boolean, ms = 4000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
  if (!check()) throw new Error('the condition did not hold in time');
}

/** The refusal a call throws, as status and message. */
function refusal(fn: () => unknown): { status: number; message: string } {
  try {
    fn();
  } catch (e) {
    if (e instanceof UserError) return { status: e.status, message: e.message };
    throw e;
  }
  throw new Error('expected a refusal');
}

/** The map request bodies sent for chapters (the menu of instructions, not the themes). */
const mapRequests = (seen: any[]) => seen.filter((b) => String(b.messages[0].content).includes(MAP_INSTRUCTION));
const themesRequests = (seen: any[]) => seen.filter((b) => String(b.messages[0].content).includes(THEMES_INSTRUCTION));

/** Reads the stored facts of a chapter. */
const factsOf = (db: Database, id: number) => chapters.get(db, id)!.map_facts;

/** Writes facts straight into a chapter, as an earlier map run would leave them. */
function seedFacts(db: Database, id: number, facts: { tension: number; mood: string; place: string; event: string; people: string[] }): void {
  const chapter = chapters.get(db, id)!;
  db.query('UPDATE chapters SET map_facts = ?, map_of = ? WHERE id = ?').run(JSON.stringify(facts), fingerprint(chapter.body), id);
}

test('the map and theme messages hold the editor prompt, fixed instruction, names and only the chapter or lines', () => {
  const messages = buildMapMessages({
    editorPrompt: 'You are the editor.',
    castNames: ['Mara'],
    knownNames: ['mara', ...Array.from({ length: 50 }, (_, i) => `Name ${i}`)],
    number: 3,
    title: 'Night 3',
    body: 'Body three.',
  });
  expect(messages[0]).toEqual({ role: 'system', content: `You are the editor.\n\n${MAP_INSTRUCTION}` });
  const known = Array.from({ length: 40 }, (_, i) => `Name ${i}`).join(', ');
  expect(messages[1]!.content).toBe(`The people of this story: Mara.\n\nNames used in earlier chapters: ${known}.\n\n# Chapter 3: Night 3\nBody three.`);

  const bare = buildMapMessages({ editorPrompt: '', castNames: [], knownNames: [], number: 1, title: 'Chapter 1', body: 'Body one.' });
  expect(bare).toEqual([
    { role: 'system', content: MAP_INSTRUCTION },
    { role: 'user', content: '# Chapter 1\nBody one.' },
  ]);

  const themes = buildThemesMessages({
    editorPrompt: 'You are the editor.',
    chapters: [
      { number: 1, title: 'Night 1', place: 'Harrow Vale', event: 'Mara leaves.' },
      { number: 3, title: 'Night 3', place: 'The Fells', event: 'She walks on.' },
    ],
  });
  expect(themes[0]).toEqual({ role: 'system', content: `You are the editor.\n\n${THEMES_INSTRUCTION}` });
  expect(themes[1]!.content).toBe('Chapter 1: Night 1 (Harrow Vale). Mara leaves.\nChapter 3: Night 3 (The Fells). She walks on.');
});

test('the request holds the editor prompt, instruction, cast names, earlier names and only that chapter', async () => {
  const { db, storyId, ids } = setup(3);
  storymap.draw(db, ENV, OWNER, storyId);
  await settled(db, storyId);
  const own = chapters.get(db, ids[1]!)!;
  const expected = buildMapMessages({
    editorPrompt: editorSettings.effective(db, storyId).prompt,
    castNames: ['Mara', 'Ewan'],
    knownNames: ['Jorren', 'Guest 1', 'Mara'],
    number: 2,
    title: own.title,
    body: own.body,
  });
  const generation = db
    .query("SELECT g.id FROM generations g JOIN map_runs r ON r.id = g.target_id WHERE g.kind = 'map' AND r.chapter_id = ?")
    .get(ids[1]!) as { id: number };
  expect(JSON.parse(getGeneration(db, generation.id)!.request_json).messages).toEqual(expected);
  expect(expected[0]!.content).toEndWith(MAP_INSTRUCTION);
  expect(expected[1]!.content).toBe('The people of this story: Mara, Ewan.\n\nNames used in earlier chapters: Jorren, Guest 1.\n\n# Chapter 2: Night 2\n' + own.body);
  expect(expected[1]!.content).not.toContain('Text of chapter 3');
});

test('the chain reads the chapters that lack facts, oldest first, then names the themes once four chapters have facts', async () => {
  const { db, storyId, ids, seen } = setup(4);
  seedFacts(db, ids[0]!, { tension: 2, mood: 'calm', place: 'Place 1', event: 'Event one.', people: ['Jorren', 'Mara'] });
  const before = db.query('SELECT id, updated_at, (SELECT COUNT(*) FROM chapter_revisions WHERE chapter_id = chapters.id) AS revisions FROM chapters ORDER BY id').all();
  const started = storymap.draw(db, ENV, OWNER, storyId)!;
  expect(storymap.view(db, OWNER, storyId).standing.running).toEqual({ part: 'chapter', generationId: started.generationId, chapterNumber: 2, left: 2 });
  await settled(db, storyId);
  expect(mapRequests(seen).map(numberOf)).toEqual([2, 3, 4]);
  expect(themesRequests(seen)).toHaveLength(1);
  expect(themesRequests(seen)[0].messages.at(-1).content).toBe(
    'Chapter 1: Night 1 (Place 1). Event one.\nChapter 2: Night 2 (Place 2). Event of chapter 2.\nChapter 3: Night 3 (Place 3). Event of chapter 3.\nChapter 4: Night 4 (Place 4). Event of chapter 4.',
  );
  expect(themesDue(db, storyId)).toBe(false);
  expect(stories.byId(db, storyId)!.map_themes_of).toBe(themesFingerprint(db, storyId));
  expect(JSON.parse(stories.byId(db, storyId)!.map_themes)).toEqual([{ name: 'First stretch', fromId: ids[0]!, toId: ids[1]! }]);
  const view = storymap.view(db, OWNER, storyId);
  expect(view.standing).toMatchObject({ total: 4, read: 4, pending: 0, themesStale: false, running: null, failed: null, available: 'ok' });
  expect(view.themes).toEqual([{ name: 'First stretch', from: 1, to: 2 }]);
  expect(view.always).toEqual(['Mara']);
  expect(mapStandingLine(view.standing)).toBe('The map is up to date.');
  expect(db.query('SELECT id, updated_at, (SELECT COUNT(*) FROM chapter_revisions WHERE chapter_id = chapters.id) AS revisions FROM chapters ORDER BY id').all()).toEqual(before);
  expect(db.query('SELECT stored FROM map_runs WHERE story_id = ? ORDER BY id').all(storyId)).toEqual([{ stored: 1 }, { stored: 1 }, { stored: 1 }, { stored: 1 }, { stored: 1 }]);
});

test('under four chapters no themes are asked for, and the chain reads three chapters', async () => {
  const { db, storyId, seen } = setup(3);
  storymap.draw(db, ENV, OWNER, storyId);
  await settled(db, storyId);
  expect(mapRequests(seen).map(numberOf)).toEqual([1, 2, 3]);
  expect(themesRequests(seen)).toHaveLength(0);
  expect(stories.byId(db, storyId)!.map_themes).toBe('');
  expect(storymap.view(db, OWNER, storyId)).toMatchObject({ themes: [], always: ['Mara'] });
  expect(storymap.view(db, OWNER, storyId).standing).toMatchObject({ total: 3, read: 3, pending: 0, themesStale: false, failed: null });
  expect(storymap.draw(db, ENV, OWNER, storyId)).toBeNull();
});

test('an unreadable reply stops the chain, stores nothing for that chapter, and is reported as failed', async () => {
  const { db, storyId, ids, seen } = setup(3, { reply: (n) => (n === 2 ? streamed('I could not do that.') : undefined) });
  storymap.draw(db, ENV, OWNER, storyId);
  await settled(db, storyId);
  expect(factsOf(db, ids[0]!)).not.toBe('');
  expect(factsOf(db, ids[1]!)).toBe('');
  expect(factsOf(db, ids[2]!)).toBe('');
  expect(mapRequests(seen).map(numberOf)).toEqual([1, 2]);
  expect(storymap.view(db, OWNER, storyId).standing).toMatchObject({
    read: 1,
    pending: 2,
    failed: "The model's answer for chapter 2 could not be read. Try again.",
  });
  const run = db.query('SELECT stored FROM map_runs WHERE chapter_id = ?').get(ids[1]!) as { stored: number };
  expect(run.stored).toBe(0);
});

test('an error reply ends the chain with the error text', async () => {
  const { db, storyId, ids } = setup(3, { reply: (n) => (n === 2 ? failing : undefined) });
  storymap.draw(db, ENV, OWNER, storyId);
  await settled(db, storyId);
  expect(factsOf(db, ids[0]!)).not.toBe('');
  expect(factsOf(db, ids[1]!)).toBe('');
  expect(storymap.view(db, OWNER, storyId).standing.failed).toContain('the model fell over');
});

test('an unreadable themes reply stores an empty list and is not asked for again', async () => {
  const { db, storyId, seen } = setup(4, { themes: () => streamed('I could not do that.') });
  storymap.draw(db, ENV, OWNER, storyId);
  await settled(db, storyId);
  expect(themesRequests(seen)).toHaveLength(1);
  expect(stories.byId(db, storyId)!.map_themes).toBe('[]');
  expect(stories.byId(db, storyId)!.map_themes_of).toBe(themesFingerprint(db, storyId));
  expect(storymap.view(db, OWNER, storyId).standing).toMatchObject({ read: 4, pending: 0, themesStale: false, failed: null });
  expect(storymap.view(db, OWNER, storyId).themes).toEqual([]);
  expect(db.query('SELECT stored FROM map_runs WHERE chapter_id IS NULL').get()).toEqual({ stored: 1 });
});

test('an edited chapter still shows its old facts, is counted as changed, and is the only chapter read again', async () => {
  const { db, storyId, ids, seen } = setup(3);
  storymap.draw(db, ENV, OWNER, storyId);
  await settled(db, storyId);
  const before = storymap.view(db, OWNER, storyId).chapters[1]!;
  db.query("UPDATE chapters SET body = body || ' More.' WHERE id = ?").run(ids[1]!);
  const after = storymap.view(db, OWNER, storyId);
  expect(after.chapters[1]).toEqual({ ...before, stale: true });
  expect(after.chapters[1]!.facts).toEqual(before.facts);
  expect(after.standing).toMatchObject({ total: 3, read: 3, pending: 1 });
  expect(mapStandingLine(after.standing)).toBe('1 chapter is new or changed.');
  const count = mapRequests(seen).length;
  storymap.draw(db, ENV, OWNER, storyId);
  await settled(db, storyId);
  expect(mapRequests(seen).slice(count).map(numberOf)).toEqual([2]);
  expect(storymap.view(db, OWNER, storyId).chapters[1]!.stale).toBe(false);
  expect(storymap.view(db, OWNER, storyId).standing.pending).toBe(0);
});

test('a second draw while the map is being drawn is refused; Stop keeps what is stored', async () => {
  const { db, storyId, ids, seen } = setup(3, { reply: (n) => (n === 2 ? slow('late', 3000) : undefined) });
  const first = storymap.draw(db, ENV, OWNER, storyId)!;
  await until(() => liveMap(db, storyId)?.chapterId === ids[1]!);
  expect(refusal(() => storymap.draw(db, ENV, OWNER, storyId))).toEqual({ status: 409, message: 'The map is already being drawn. Wait for it or press Stop.' });
  expect(storymap.view(db, OWNER, storyId).standing.running).toMatchObject({ chapterNumber: 2, left: 1 });
  expect(liveRuns(db, OWNER)).toContainEqual({ id: liveMap(db, storyId)!.generationId, kind: 'map', href: `/stories/${storyId}/map` });
  expect(liveMap(db, storyId)!.generationId).not.toBe(first.generationId);
  storymap.stop(db, OWNER, storyId);
  await settled(db, storyId);
  expect(factsOf(db, ids[0]!)).not.toBe('');
  expect(factsOf(db, ids[1]!)).toBe('');
  expect(factsOf(db, ids[2]!)).toBe('');
  expect(mapRequests(seen).map(numberOf)).toEqual([1, 2]);
  expect(storymap.view(db, OWNER, storyId).standing).toMatchObject({ read: 1, pending: 2, running: null, failed: null });
});

test("another owner's story is a 404 everywhere", () => {
  const { db, storyId, ids } = setup(1);
  const other = OWNER + 1;
  expect(refusal(() => storymap.view(db, other, storyId)).status).toBe(404);
  expect(refusal(() => storymap.draw(db, ENV, other, storyId)).status).toBe(404);
  expect(refusal(() => storymap.stop(db, other, storyId)).status).toBe(404);
  expect(factsOf(db, ids[0]!)).toBe('');
  expect(db.query('SELECT COUNT(*) AS n FROM map_runs').get()).toEqual({ n: 0 });
});

test('a theme whose chapters are no longer an unbroken run is not drawn', async () => {
  const { db, storyId, ids } = setup(4);
  storymap.draw(db, ENV, OWNER, storyId);
  await settled(db, storyId);
  expect(storymap.view(db, OWNER, storyId).themes).toEqual([{ name: 'First stretch', from: 1, to: 2 }]);
  chapters.moveTo(db, ids[2]!, 4);
  expect(storymap.view(db, OWNER, storyId).themes).toEqual([{ name: 'First stretch', from: 1, to: 2 }]);
  chapters.moveTo(db, ids[0]!, 4);
  expect(storymap.view(db, OWNER, storyId).themes).toEqual([]);
});

test('a theme with a chapter in the trash is not drawn', async () => {
  const { db, storyId, ids } = setup(4);
  storymap.draw(db, ENV, OWNER, storyId);
  await settled(db, storyId);
  chapters.remove(db, ids[0]!);
  expect(storymap.view(db, OWNER, storyId).themes).toEqual([]);
});

test('no editor gives no-editor and draw is refused', () => {
  const { db, storyId } = setup(1, { editor: false });
  const view = storymap.view(db, OWNER, storyId);
  expect(view.standing.available).toBe('no-editor');
  expect(view.chapters[0]!.facts).toBeNull();
  expect(refusal(() => storymap.draw(db, ENV, OWNER, storyId)).status).toBe(400);
});

test('a map run lives together with a notes run in one story, in either order', async () => {
  const { db, storyId } = setup(2, { reply: () => slow('facts', 3000) });
  const notes = startNotesRun(db, ENV, storyId, { mode: 'distill' }, false);
  const started = storymap.draw(db, ENV, OWNER, storyId)!;
  expect(getGeneration(db, started.generationId)).not.toBeNull();
  abortGeneration(db, notes.generationId);
  storymap.stop(db, OWNER, storyId);
  await settled(db, storyId);
  await ended(db, notes.generationId);
});

test('the facade exposes the group', async () => {
  const { db, storyId } = setup(1);
  const data = createData(db, ENV);
  expect(await data.storymap.view(OWNER, storyId)).toMatchObject({ standing: { total: 1, read: 0, pending: 1, available: 'ok' } });
});

test('redraw reads every chapter again, keeping the old facts drawn meanwhile, and is refused while a run is live', async () => {
  const { db, storyId, seen } = setup(3);
  storymap.draw(db, ENV, OWNER, storyId);
  await settled(db, storyId);
  const count = mapRequests(seen).length;
  expect(storymap.view(db, OWNER, storyId).standing.pending).toBe(0);
  storymap.redraw(db, ENV, OWNER, storyId);
  expect(storymap.view(db, OWNER, storyId).chapters.every((c) => c.facts !== null)).toBe(true);
  expect(refusal(() => storymap.redraw(db, ENV, OWNER, storyId)).status).toBe(409);
  await settled(db, storyId);
  expect(mapRequests(seen).slice(count).map(numberOf)).toEqual([1, 2, 3]);
  expect(storymap.view(db, OWNER, storyId).standing).toMatchObject({ read: 3, pending: 0 });
  expect(refusal(() => storymap.redraw(db, ENV, OWNER + 1, storyId)).status).toBe(404);
});

test('the chain ends with the circle: the people around the cast member in every chapter, judged by the editor', async () => {
  const seenPeople: any[] = [];
  const { db, storyId, ids, seen } = setup(3);
  storymap.draw(db, ENV, OWNER, storyId);
  await settled(db, storyId);
  for (const body of seen) if (String(body.messages[0].content).includes(PEOPLE_INSTRUCTION)) seenPeople.push(body);
  expect(seenPeople).toHaveLength(1);
  const asked = String(seenPeople[0].messages.at(-1).content);
  expect(asked).toContain('The central character: Mara.');
  expect(asked).toContain('- Jorren (chapters 1, 2, 3)');
  expect(asked).toContain('- Guest 2 (chapter 2)');
  expect(asked).toContain('Event of chapter 1.');
  // the default mock answer names nobody: the circle is stored, drawn from the facts, with nobody judged yet
  const view = storymap.view(db, OWNER, storyId);
  expect(view.standing).toMatchObject({ pending: 0, circleStale: false, failed: null });
  expect(view.circle!.center).toMatchObject({ name: 'Mara', pictureVersion: 0 });
  expect(view.circle!.center.characterId).not.toBeNull();
  expect(view.circle!.people.map((p) => p.name)).toEqual(['Jorren', 'Guest 1', 'Guest 2', 'Guest 3']);
  expect(view.circle!.people[0]).toEqual({ name: 'Jorren', chapters: [1, 2, 3], firstChapterId: ids[0]!, bond: null, side: null, words: '' });
  expect(view.circle!.pairs).toEqual([[0, 1], [0, 2], [0, 3]]);
  // a stored judgement shows up by name, whatever the case
  db.query('UPDATE stories SET map_people = ? WHERE id = ?').run(JSON.stringify({ center: 'mara', people: [{ name: 'JORREN', bond: 9, side: 'Both', words: ' cheated her, then followed her ' }] }), storyId);
  expect(storymap.view(db, OWNER, storyId).circle!.people[0]).toMatchObject({ name: 'Jorren', bond: 5, side: 'both', words: 'cheated her, then followed her' });
  // a new chapter makes the circle stale again
  chapters.add(db, storyId, '# Night 4\n\nText of chapter 4.', 'generated');
  storymap.draw(db, ENV, OWNER, storyId);
  await settled(db, storyId);
  expect(seen.filter((body) => String(body.messages[0].content).includes(PEOPLE_INSTRUCTION))).toHaveLength(2);
});
