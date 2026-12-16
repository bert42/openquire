import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections } from '../src/lib/server/connections/repo';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { NOTES_BUSY_TEXT, PLAN_BUSY_TEXT, UserError } from '../src/lib/server/errors';
import { modelRequest } from '../src/lib/server/models/request';
import { editorSettings, resolveModel, writerSettings } from '../src/lib/server/models/settings';
import { startNotesRun } from '../src/lib/server/notes/runs';
import { startAsk, stopAsk } from '../src/lib/server/plan/runs';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { abortGeneration, getGeneration, isRunning, subscribe, type EndStatus } from '../src/lib/server/workbench/generations';
import { discardRuns, replyOutcome, runState, startRun, stopRun, untilEnded, type RunPlan } from '../src/lib/server/workbench/runs';
import { testDb } from './helpers/db';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';

setDefaultTimeout(20_000);

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const chunk = (content: string) => ({ choices: [{ delta: { content } }] });
const streamed = (text: string, completion = 20): MockReply => ({
  stream: [chunk(text), { choices: [], usage: { prompt_tokens: 10, completion_tokens: completion } }, '[DONE]'],
});
const slow: MockReply = { stream: [chunk('Part'), { delayMs: 5000 }, chunk('.'), '[DONE]'] };
const MESSAGES = [{ role: 'user' as const, content: 'Read the lighthouse chapter.' }];

/** A story with one chapter, the editor and the writer configured to a mock answering with the queued replies in turn. */
function setup(replies: MockReply[] = []) {
  const queue = [...replies];
  const mock = startMockOpenAI({ chat: () => queue.shift() ?? streamed('{"suggestions":[]}') });
  stops.push(mock.stop);
  const db = testDb();
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Lighthouse', newCharacters: ['Mara'] });
  chapters.add(db, storyId, 'Chapter one: the keeper has two lamps.', 'generated');
  const cid = connections.save(db, { name: 'Mock', baseUrl: mock.url });
  editorSettings.update(db, editorSettings.global(db).id, { connection_id: cid, model: 'editor-model', max_tokens: 50, context_length: 1000 });
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: cid, model: 'writer-model', max_tokens: 8000, context_length: 100_000 });
  return { db, storyId };
}

/** A notes run row of the story, inserted by hand. */
function notesRow(db: Database, storyId: number): number {
  return Number(db.query("INSERT INTO notes_runs (story_id, kind) VALUES (?, 'distill')").run(storyId).lastInsertRowid);
}

/** A plan for a story-scoped notes run with the editor's request; overrides change any part. */
function notesPlan(db: Database, storyId: number, over: Partial<RunPlan> = {}): RunPlan {
  const { settings, conn } = resolveModel('editor', db, storyId, {});
  return { scope: { storyId }, kind: 'notes', conn, request: modelRequest(settings, MESSAGES), insert: () => notesRow(db, storyId), ...over };
}

/** Resolves once the generation has ended. */
function ended(db: Database, id: number): Promise<string> {
  return new Promise((resolve) => {
    const row = getGeneration(db, id)!;
    if (!['pending', 'streaming'].includes(row.status)) return resolve(row.status);
    subscribe(db, id, { onDelta() {}, onEnd: (s) => resolve(s) });
  });
}

/** Resolves once the run has started delivering text (so its reply was taken from the mock's queue). */
function started(db: Database, id: number): Promise<void> {
  return new Promise((resolve) => subscribe(db, id, { onDelta: () => resolve(), onEnd: () => resolve() }));
}

/** The thrown error of a call, or null. */
function thrown(fn: () => unknown): unknown {
  try {
    fn();
    return null;
  } catch (e) {
    return e;
  }
}

/** The refusal of a call, as status, message and link. */
function refusal(fn: () => unknown) {
  const e = thrown(fn);
  if (!(e instanceof UserError)) throw new Error(`expected a refusal, got ${e}`);
  return { status: e.status, message: e.message, link: e.extra?.link };
}

test("startRun inserts the kind's row and its generation together, and calls finish with the row id when the run ends", async () => {
  const { db, storyId } = setup([streamed('hello')]);
  const ends: [number, EndStatus][] = [];
  const { id, generationId } = startRun(db, () => notesPlan(db, storyId, { finish: (runId, status) => ends.push([runId, status]) }));
  expect(getGeneration(db, generationId)).toMatchObject({ kind: 'notes', story_id: storyId, target_id: id });
  expect(JSON.parse(getGeneration(db, generationId)!.request_json)).toMatchObject({ model: 'editor-model', max_tokens: 50, messages: MESSAGES });
  expect(await ended(db, generationId)).toBe('done');
  expect(ends).toEqual([[id, 'done']]);
});

test('a refusal anywhere in the start comes out as the sentence and leaves no row behind', async () => {
  const { db, storyId } = setup([slow]);
  const live = startRun(db, () => notesPlan(db, storyId));
  const rows = () => (db.query('SELECT COUNT(*) AS n FROM notes_runs').get() as { n: number }).n;
  expect(rows()).toBe(1);
  // busy: the row inserted in the transaction is rolled back
  expect(refusal(() => startRun(db, () => notesPlan(db, storyId))).message).toBe(NOTES_BUSY_TEXT);
  expect(rows()).toBe(1);
  // the kind's own refusal and a not-configured role, both mapped
  expect(refusal(() => startRun(db, () => { throw new UserError('Story not found', 404); }))).toEqual({ status: 404, message: 'Story not found', link: undefined });
  editorSettings.update(db, editorSettings.global(db).id, { model: null });
  expect(refusal(() => startRun(db, () => notesPlan(db, storyId))).message).toBe('Set a connection and model for the editor first');
  // an unexpected error is not a refusal
  const boom = new Error('boom');
  expect(thrown(() => startRun(db, () => { throw boom; }))).toBe(boom);
  abortGeneration(db, live.generationId);
  await ended(db, live.generationId);
});

test('a request over the context is refused before anything is stored, unless the plan allows it', async () => {
  const { db, storyId } = setup([streamed('fits anyway')]);
  editorSettings.update(db, editorSettings.global(db).id, { context_length: 2 });
  let inserted = 0;
  const over = refusal(() => startRun(db, () => notesPlan(db, storyId, { insert: () => ++inserted })));
  expect(over.status).toBe(400);
  expect(over.message).toMatch(/^This needs about \d+ tokens, but the editor model takes 2\. Choose a model with a larger context in the editor settings\.$/);
  expect(inserted).toBe(0);
  const allowed = startRun(db, () => notesPlan(db, storyId, { overContext: 'allow' }));
  expect(await ended(db, allowed.generationId)).toBe('done');
});

test('replyOutcome: ok when it reads, cut when the reply used the whole output limit, else unreadable', async () => {
  const { db, storyId } = setup([streamed('half a repl', 50), streamed('I could not.', 20)]);
  const cut = startRun(db, () => notesPlan(db, storyId));
  await ended(db, cut.generationId);
  const short = startRun(db, () => notesPlan(db, storyId));
  await ended(db, short.generationId);
  expect(replyOutcome(db, 'notes', cut.id, false)).toBe('cut');
  expect(replyOutcome(db, 'notes', cut.id, true)).toBe('ok');
  expect(replyOutcome(db, 'notes', short.id, false)).toBe('unreadable');
  expect(replyOutcome(db, 'notes', notesRow(db, storyId), false)).toBe('unreadable');
});

test('runState follows the newest run of a target; stopRun stops it and discardRuns deletes its rows', async () => {
  const { db, storyId } = setup([slow, slow, { status: 500, json: { error: { message: 'down' } } }, streamed('done')]);
  const row = notesRow(db, storyId);
  expect(runState(db, 'notes', row)).toEqual({ generation: null, state: 'none' });

  const first = startRun(db, () => notesPlan(db, storyId, { insert: () => row }));
  expect(runState(db, 'notes', row).state).toBe('running');
  await started(db, first.generationId);
  stopRun(db, 'notes', row);
  expect(await ended(db, first.generationId)).toBe('aborted');
  expect(runState(db, 'notes', row)).toMatchObject({ generation: { id: first.generationId }, state: 'stopped' });
  stopRun(db, 'notes', row); // nothing live: a no-op

  const second = startRun(db, () => notesPlan(db, storyId, { insert: () => row }));
  await started(db, second.generationId);
  const gone = untilEnded(db, second.generationId, 10_000);
  discardRuns(db, 'notes', row);
  await gone;
  expect(getGeneration(db, second.generationId)).toBeNull();
  expect(runState(db, 'notes', row)).toEqual({ generation: null, state: 'none' });

  const failed = startRun(db, () => notesPlan(db, storyId, { insert: () => row }));
  await ended(db, failed.generationId);
  expect(runState(db, 'notes', row).state).toBe('failed');
  const done = startRun(db, () => notesPlan(db, storyId, { insert: () => row }));
  await ended(db, done.generationId);
  expect(runState(db, 'notes', row).state).toBe('done');
});

test('untilEnded resolves when the run ends, at once when it is not running, and at the timeout otherwise', async () => {
  const { db, storyId } = setup([slow, slow]);
  const a = startRun(db, () => notesPlan(db, storyId));
  const waited = untilEnded(db, a.generationId, 10_000);
  abortGeneration(db, a.generationId);
  await waited;
  expect(isRunning(db, a.generationId)).toBe(false);
  expect(getGeneration(db, a.generationId)!.status).toBe('aborted');
  await untilEnded(db, a.generationId, 10_000); // already ended: resolves at once

  const b = startRun(db, () => notesPlan(db, storyId));
  const t0 = Date.now();
  await untilEnded(db, b.generationId, 100);
  expect(Date.now() - t0).toBeLessThan(2000);
  expect(isRunning(db, b.generationId)).toBe(true);
  abortGeneration(db, b.generationId);
  await ended(db, b.generationId);
});

test("a story's live notes run or plan ask refuses the next story-scoped start with the live run's sentence and page", async () => {
  const { db, storyId } = setup([slow, slow, slow, slow]);
  const notesLink = { href: `/stories/${storyId}/notes`, label: 'open the notes' };
  const planLink = { href: `/stories/${storyId}/plan`, label: 'open the plan' };
  const notes = () => startNotesRun(db, {}, storyId, { mode: 'distill' }, false);
  const ask = () => startAsk(db, {}, storyId, { kind: 'next', count: 2, lean: '' });

  const liveNotes = notes();
  expect(refusal(notes)).toEqual({ status: 409, message: NOTES_BUSY_TEXT, link: notesLink });
  expect(refusal(ask)).toEqual({ status: 409, message: NOTES_BUSY_TEXT, link: notesLink });
  abortGeneration(db, liveNotes.generationId);
  await ended(db, liveNotes.generationId);

  const liveAsk = ask();
  expect(refusal(ask)).toEqual({ status: 409, message: PLAN_BUSY_TEXT, link: planLink });
  expect(refusal(notes)).toEqual({ status: 409, message: PLAN_BUSY_TEXT, link: planLink });
  expect(PLAN_BUSY_TEXT).toBe('The co-author is still looking ahead for the plan. Wait for it or press Stop.');
  stopAsk(db, storyId);
  await ended(db, liveAsk.generationId);
});
