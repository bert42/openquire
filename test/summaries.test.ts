import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections } from '../src/lib/server/connections/repo';
import { createData } from '../src/lib/server/data';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import { editorSettings, writerSettings } from '../src/lib/server/models/settings';
import { startNotesRun } from '../src/lib/server/notes/runs';
import { setLimits } from '../src/lib/server/policy/limits';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import * as summaries from '../src/lib/server/summaries/actions';
import { buildSummaryMessages, SUMMARY_INSTRUCTION } from '../src/lib/server/summaries/prompts';
import { fingerprint, liveSummaries, startSummary } from '../src/lib/server/summaries/runs';
import { getGeneration, subscribe } from '../src/lib/server/workbench/generations';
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

/** The chapter number a summary request is about, read from its user message. */
const numberOf = (body: any): number => Number(/# Chapter (\d+)/.exec(body.messages.at(-1).content)![1]);

/**
 * A story of n chapters with a mock model: the editor answers a summary request with "Summary of chapter <n>." unless
 * reply gives something else for that chapter.
 */
function setup(n = 3, opts: { reply?: (chapter: number) => MockReply | undefined; editor?: boolean } = {}) {
  const seen: any[] = [];
  const m = startMockOpenAI({
    chat: (body) => {
      seen.push(body);
      if (!String(body.messages[0].content).includes(SUMMARY_INSTRUCTION)) return streamed('{"suggestions":[]}');
      const chapter = numberOf(body);
      return opts.reply?.(chapter) ?? streamed(`Summary of chapter ${chapter}.`);
    },
  });
  stops.push(m.stop);
  const db = testDb();
  const storyId = stories.create(db, OWNER, { title: 'The Lighthouse', newCharacters: ['Mara', 'Ewan'] });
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

/** Resolves once the story has no live summary run. */
async function settled(db: Database, storyId: number): Promise<void> {
  for (let i = 0; i < 400 && liveSummaries(db, storyId).length > 0; i++) await new Promise((r) => setTimeout(r, 10));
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

const summaryOf = (db: Database, id: number) => chapters.get(db, id)!.summary;

test('the request holds the editor prompt, the fixed instruction, the cast names and only that chapter', async () => {
  const { db, storyId, ids } = setup();
  const run = startSummary(db, ENV, ids[1]!, false);
  await ended(db, run.generationId);
  const own = chapters.get(db, ids[1]!)!;
  const expected = buildSummaryMessages({ editorPrompt: editorSettings.effective(db, storyId).prompt, castNames: ['Mara', 'Ewan'], number: 2, title: own.title, body: own.body });
  expect(JSON.parse(getGeneration(db, run.generationId)!.request_json).messages).toEqual(expected);
  expect(expected[0]!.content).toEndWith(SUMMARY_INSTRUCTION);
  expect(expected[1]!.content).toBe('The people of this story: Mara, Ewan.\n\n# Chapter 2: Night 2\n' + own.body);
  expect(expected[1]!.content).not.toContain('Text of chapter 1');
});

test('a finished run becomes the summary, fresh, without touching the chapter time or its revisions', async () => {
  const { db, ids } = setup();
  const before = db.query('SELECT updated_at, (SELECT COUNT(*) FROM chapter_revisions WHERE chapter_id = chapters.id) AS revisions FROM chapters WHERE id = ?').get(ids[0]!);
  const { generationId } = summaries.write(db, ENV, OWNER, ids[0]!);
  expect(summaries.forChapter(db, OWNER, ids[0]!)).toMatchObject({ state: 'running', generationId });
  await ended(db, generationId);
  expect(summaries.forChapter(db, OWNER, ids[0]!)).toMatchObject({ text: 'Summary of chapter 1.', stale: false, state: 'done', generationId: null, error: null, available: 'ok' });
  expect(db.query('SELECT updated_at, (SELECT COUNT(*) FROM chapter_revisions WHERE chapter_id = chapters.id) AS revisions FROM chapters WHERE id = ?').get(ids[0]!)).toEqual(before);
  expect(chapters.get(db, ids[0]!)!.summary_of).toBe(fingerprint(chapters.get(db, ids[0]!)!.body));
});

test('a failed run, an empty reply and a stopped run leave the chapter without a summary', async () => {
  const { db, storyId, ids } = setup(3, { reply: (n) => (n === 1 ? failing : n === 2 ? streamed('   ') : slow('late', 3000)) });
  await ended(db, summaries.write(db, ENV, OWNER, ids[0]!).generationId);
  expect(summaries.forChapter(db, OWNER, ids[0]!)).toMatchObject({ text: '', state: 'failed' });
  expect(summaries.forChapter(db, OWNER, ids[0]!).error).toContain('the model fell over');
  await ended(db, summaries.write(db, ENV, OWNER, ids[1]!).generationId);
  expect(summaryOf(db, ids[1]!)).toBe('');
  const third = summaries.write(db, ENV, OWNER, ids[2]!);
  summaries.stop(db, OWNER, storyId);
  await ended(db, third.generationId);
  expect(summaries.forChapter(db, OWNER, ids[2]!)).toMatchObject({ text: '', state: 'stopped' });
});

test('a second ask for the same chapter is refused while the first runs; another chapter is not', async () => {
  const { db, storyId, ids } = setup(2, { reply: () => slow('S') });
  summaries.write(db, ENV, OWNER, ids[0]!);
  expect(refusal(() => summaries.write(db, ENV, OWNER, ids[0]!))).toEqual({ status: 409, message: 'A summary of this chapter is already being written.' });
  expect(refusal(() => summaries.save(db, OWNER, ids[0]!, 'mine'))).toEqual({ status: 409, message: 'A summary of this chapter is already being written.' });
  summaries.write(db, ENV, OWNER, ids[1]!);
  await settled(db, storyId);
  expect([summaryOf(db, ids[0]!), summaryOf(db, ids[1]!)]).toEqual(['S', 'S']);
});

test('a summary run and a notes run live together in one story, in either order', async () => {
  const { db, storyId, ids } = setup(2, { reply: () => slow('S') });
  const first = summaries.write(db, ENV, OWNER, ids[0]!);
  const notes = startNotesRun(db, ENV, storyId, { mode: 'distill' }, false);
  const second = summaries.write(db, ENV, OWNER, ids[1]!);
  await Promise.all([ended(db, first.generationId), ended(db, notes.generationId), ended(db, second.generationId)]);
  expect([summaryOf(db, ids[0]!), summaryOf(db, ids[1]!)]).toEqual(['S', 'S']);
});

test('catch-up works through the chapters without a summary, oldest first, and says how many are left', async () => {
  const { db, storyId, ids, seen } = setup(4, { reply: (n) => slow(`Summary of chapter ${n}.`, 60) });
  summaries.save(db, OWNER, ids[1]!, 'By hand.');
  expect(summaries.standing(db, OWNER, storyId)).toMatchObject({ missingAll: 3, running: null });
  const started = summaries.catchUp(db, ENV, OWNER, storyId)!;
  expect(summaries.standing(db, OWNER, storyId).running).toEqual({ generationId: started.generationId, chapterId: ids[0]!, chapterNumber: 1, chain: true, left: 2 });
  expect(refusal(() => summaries.catchUp(db, ENV, OWNER, storyId)).status).toBe(409);
  await ended(db, started.generationId);
  await settled(db, storyId);
  expect(ids.map((id) => summaryOf(db, id))).toEqual(['Summary of chapter 1.', 'By hand.', 'Summary of chapter 3.', 'Summary of chapter 4.']);
  expect(seen.filter((b) => String(b.messages[0].content).includes(SUMMARY_INSTRUCTION)).map(numberOf)).toEqual([1, 3, 4]);
  expect(summaries.catchUp(db, ENV, OWNER, storyId)).toBeNull();
});

test('a failing chapter ends the catch-up and keeps what was done; Stop does the same', async () => {
  const a = setup(4, { reply: (n) => (n === 2 ? failing : undefined) });
  await ended(a.db, summaries.catchUp(a.db, ENV, OWNER, a.storyId)!.generationId);
  await settled(a.db, a.storyId);
  expect(a.ids.map((id) => summaryOf(a.db, id))).toEqual(['Summary of chapter 1.', '', '', '']);
  expect(summaries.standing(a.db, OWNER, a.storyId)).toMatchObject({ missingAll: 3, running: null });

  const b = setup(3, { reply: (n) => (n === 2 ? slow('late', 3000) : undefined) });
  await ended(b.db, summaries.catchUp(b.db, ENV, OWNER, b.storyId)!.generationId);
  expect(summaries.standing(b.db, OWNER, b.storyId).running).toMatchObject({ chapterNumber: 2, left: 1 });
  summaries.stop(b.db, OWNER, b.storyId);
  await settled(b.db, b.storyId);
  expect(b.ids.map((id) => summaryOf(b.db, id))).toEqual(['Summary of chapter 1.', '', '']);
});

test('standing counts the older chapters by the window', () => {
  const { db, storyId, ids } = setup(8);
  expect(summaries.standing(db, OWNER, storyId)).toMatchObject({ on: false, full: 5, total: 8, older: 3, summarised: 0, missing: 3, missingAll: 8 });
  summaries.save(db, OWNER, ids[0]!, 'One.');
  summaries.save(db, OWNER, ids[6]!, 'Seven.');
  summaries.setOptions(db, OWNER, storyId, { on: true, full: 6 });
  expect(summaries.standing(db, OWNER, storyId)).toMatchObject({ on: true, full: 6, older: 2, summarised: 1, missing: 1, missingAll: 6 });
  summaries.setOptions(db, OWNER, storyId, { on: true, full: 50 });
  expect(summaries.standing(db, OWNER, storyId)).toMatchObject({ older: 0, summarised: 0, missing: 0 });
});

test('setOptions keeps the number between 1 and 50 and whole', () => {
  const { db, storyId } = setup(1);
  for (const full of [0, 51, 2.5, Number.NaN]) {
    expect(refusal(() => summaries.setOptions(db, OWNER, storyId, { on: true, full }))).toEqual({ status: 400, message: 'Keep between 1 and 50 chapters in full.' });
  }
  expect(stories.byId(db, storyId)).toMatchObject({ summarize_older: 0, full_chapters: 5 });
  summaries.setOptions(db, OWNER, storyId, { on: true, full: 1 });
  expect(stories.byId(db, storyId)).toMatchObject({ summarize_older: 1, full_chapters: 1 });
});

test('a hand edit is kept trimmed and fresh; a chapter edit makes it stale; a blank text removes it; 4000 at most', () => {
  const { db, ids } = setup(1);
  summaries.save(db, OWNER, ids[0]!, '  Mine.  ');
  expect(summaries.forChapter(db, OWNER, ids[0]!)).toMatchObject({ text: 'Mine.', stale: false, state: 'none' });
  db.query("UPDATE chapters SET body = body || ' More.' WHERE id = ?").run(ids[0]!);
  expect(summaries.forChapter(db, OWNER, ids[0]!)).toMatchObject({ text: 'Mine.', stale: true });
  summaries.save(db, OWNER, ids[0]!, 'Mine, again.');
  expect(summaries.forChapter(db, OWNER, ids[0]!).stale).toBe(false);
  expect(refusal(() => summaries.save(db, OWNER, ids[0]!, 'x'.repeat(4001)))).toEqual({ status: 400, message: 'A summary can be 4000 characters at most.' });
  summaries.save(db, OWNER, ids[0]!, '   ');
  expect(chapters.get(db, ids[0]!)).toMatchObject({ summary: '', summary_of: '' });
});

test("another owner's story or chapter is a 404 everywhere", () => {
  const { db, storyId, ids } = setup(1);
  const other = OWNER + 1;
  expect(refusal(() => summaries.standing(db, other, storyId)).status).toBe(404);
  expect(refusal(() => summaries.forChapter(db, other, ids[0]!)).status).toBe(404);
  expect(refusal(() => summaries.setOptions(db, other, storyId, { on: true, full: 5 })).status).toBe(404);
  expect(refusal(() => summaries.write(db, ENV, other, ids[0]!)).status).toBe(404);
  expect(refusal(() => summaries.catchUp(db, ENV, other, storyId)).status).toBe(404);
  expect(refusal(() => summaries.stop(db, other, storyId)).status).toBe(404);
  expect(refusal(() => summaries.save(db, other, ids[0]!, 'x')).status).toBe(404);
  expect(stories.byId(db, storyId)!.summarize_older).toBe(0);
  expect(summaryOf(db, ids[0]!)).toBe('');
});

test('afterAccept starts a summary only when the story has the switch on', async () => {
  const { db, storyId, ids } = setup(2);
  summaries.afterAccept(db, ENV, ids[0]!);
  expect(liveSummaries(db, storyId)).toEqual([]);
  summaries.setOptions(db, OWNER, storyId, { on: true, full: 5 });
  summaries.afterAccept(db, ENV, ids[1]!);
  await settled(db, storyId);
  expect([summaryOf(db, ids[0]!), summaryOf(db, ids[1]!)]).toEqual(['', 'Summary of chapter 2.']);
});

test('afterAccept never throws: no editor, a chapter over the context, a run limit, a chapter that is gone', () => {
  const none = setup(1, { editor: false });
  summaries.setOptions(none.db, OWNER, none.storyId, { on: true, full: 5 });
  expect(summaries.standing(none.db, OWNER, none.storyId).available).toBe('no-editor');
  expect(() => summaries.afterAccept(none.db, ENV, none.ids[0]!)).not.toThrow();
  expect(refusal(() => summaries.write(none.db, ENV, OWNER, none.ids[0]!)).status).toBe(400);

  const long = setup(1);
  summaries.setOptions(long.db, OWNER, long.storyId, { on: true, full: 5 });
  long.db.query('UPDATE chapters SET body = ? WHERE id = ?').run('word '.repeat(2000), long.ids[0]!);
  expect(() => summaries.afterAccept(long.db, ENV, long.ids[0]!)).not.toThrow();
  expect(liveSummaries(long.db, long.storyId)).toEqual([]);

  const full = setup(1);
  summaries.setOptions(full.db, OWNER, full.storyId, { on: true, full: 5 });
  setLimits(full.db, { stories: 9, chapters: 9, characters: 9, gallery: 9, pictureBytes: 9, userBytes: 1e9, runs: 0, usedBytes: () => 0 });
  expect(() => summaries.afterAccept(full.db, ENV, full.ids[0]!)).not.toThrow();
  expect(liveSummaries(full.db, full.storyId)).toEqual([]);
  expect(() => summaries.afterAccept(full.db, ENV, 99_999)).not.toThrow();
});

test('the facade exposes the group', async () => {
  const { db, storyId } = setup(1);
  const data = createData(db, ENV);
  expect(await data.summaries.standing(OWNER, storyId)).toMatchObject({ on: false, total: 1 });
});
