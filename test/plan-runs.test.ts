import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections } from '../src/lib/server/connections/repo';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { NOTES_BUSY_TEXT, PLAN_BUSY_TEXT, UserError } from '../src/lib/server/errors';
import { editorSettings, writerSettings } from '../src/lib/server/models/settings';
import { startNotesRun } from '../src/lib/server/notes/runs';
import { chapters } from '../src/lib/server/storyline/repo';
import { stories } from '../src/lib/server/stories/repo';
import { outline } from '../src/lib/server/plan/outline';
import { askState, askRuns, rereadUnreadable, dismissDirection, dismissRun, finishAsk, startAsk, stopAsk, takeDirection } from '../src/lib/server/plan/runs';
import { getGeneration, subscribe } from '../src/lib/server/workbench/generations';
import { testDb } from './helpers/db';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';

setDefaultTimeout(20_000);

const ENV: Record<string, string | undefined> = {};
const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const chunk = (content: string) => ({ choices: [{ delta: { content } }] });
const streamed = (text: string, completion = 20): MockReply => ({
  stream: [chunk(text.slice(0, 10)), chunk(text.slice(10)), { choices: [], usage: { prompt_tokens: 100, completion_tokens: completion } }, '[DONE]'],
});

const DIRECTIONS = {
  directions: [
    { title: 'The device', pitch: 'She is shown the device and it hums.', chapters: [{ title: 'Shown it', beats: ['he lifts the cloth', 'it hums'] }, { title: 'It answers', beats: ['she speaks to it'] }] },
    { title: 'A false kindness', pitch: 'A stranger is kind, and lies.', chapters: [{ title: 'The stranger', beats: ['he offers bread'] }] },
  ],
};
const DIRECTIONS_JSON = JSON.stringify(DIRECTIONS);

/** A story with three chapters, a planned card and a configured writer answering from the queue. */
function setup(replies: MockReply[] = [streamed(DIRECTIONS_JSON)]) {
  const queue = [...replies];
  const mock = startMockOpenAI({ chat: () => queue.shift() ?? streamed(DIRECTIONS_JSON) });
  stops.push(mock.stop);
  const db = testDb();
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Lighthouse', newCharacters: ['Mara'] });
  stories.update(db, LOCAL_OWNER_ID, storyId, { premise: 'Fog and a lamp.', notes: '## People\n- Mara keeps the light' });
  for (const body of ['Chapter one.', 'Chapter two.', 'Chapter three.']) chapters.add(db, storyId, body, 'generated');
  outline.add(db, storyId, { title: 'Planned', beats: '- the lamp gutters' });
  const connectionId = connections.save(db, { name: 'Mock', baseUrl: mock.url });
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: connectionId, model: 'writer-model', max_tokens: 8000, context_length: 100_000 });
  return { db, storyId, mock };
}

/** Resolves once the generation has ended. */
function ended(db: Database, id: number): Promise<string> {
  return new Promise((resolve) => {
    const row = getGeneration(db, id)!;
    if (!['pending', 'streaming'].includes(row.status)) return resolve(row.status);
    subscribe(db, id, { onDelta() {}, onEnd: (s) => resolve(s) });
  });
}

/** The rejection of a promise, as status and message. */
async function refusal(p: () => unknown) {
  const e = await Promise.resolve()
    .then(p)
    .then(
      () => null,
      (err) => err,
    );
  if (!(e instanceof UserError)) throw new Error(`expected a refusal, got ${e}`);
  return { status: e.status, message: e.message, link: e.extra?.link };
}

test('an ask sends premise, planned chapters and the lean, then stores its directions', async () => {
  const { db, storyId, mock } = setup();
  const { runId, generationId } = startAsk(db, ENV, storyId, { kind: 'next', count: 3, lean: 'toward the fog' });
  await ended(db, generationId);
  const body = mock.requests[0]!.body as { messages: { role: string; content: string }[] };
  expect(body.messages[0]!.content).toContain('## What this story is\nFog and a lamp.');
  expect(body.messages[0]!.content).toContain('## Planned ahead\nChapter 4: Planned\n- the lamp gutters');
  // the chapters travel inside the one user message, never as the model's own replies (it would write the next one)
  expect(body.messages.some((m) => m.role === 'assistant')).toBe(false);
  const last = body.messages.at(-1)!;
  expect(last.role).toBe('user');
  expect(last.content).toContain('## The story so far');
  expect(last.content).toContain('Where could this story go over the next 3 chapters?\n\nLean toward: toward the fog');
  expect(last.content.endsWith('Reply with the JSON object only. Do not write a chapter, a scene or any prose outside the JSON.')).toBe(true);
  const run = db.query('SELECT kind, lean, count, outcome FROM plan_runs WHERE id = ?').get(runId);
  expect(run).toEqual({ kind: 'next', lean: 'toward the fog', count: 3, outcome: 'ok' });
  expect(askState(db, storyId)).toMatchObject({ live: false, failure: null, lean: 'toward the fog' });
  const asks = askRuns(db, storyId);
  expect(asks).toHaveLength(1);
  expect(asks[0]!.directions.map((d) => d.title)).toEqual(['The device', 'A false kindness']);
  expect(asks[0]!.directions[0]!.chapters).toEqual([
    { title: 'Shown it', used: false, beats: [{ text: 'he lifts the cloth', used: false, added: false, guideThread: null }, { text: 'it hums', used: false, added: false, guideThread: null }] },
    { title: 'It answers', used: false, beats: [{ text: 'she speaks to it', used: false, added: false, guideThread: null }] },
  ]);
});

test('Take appends every chapter of a direction and deletes it; Dismiss and Dismiss all remove the rest', async () => {
  const { db, storyId } = setup();
  const { generationId } = startAsk(db, ENV, storyId, { kind: 'next', count: 2, lean: '' });
  await ended(db, generationId);
  const asks = askRuns(db, storyId);
  const first = asks[0]!.directions[0]!;
  expect(takeDirection(db, first.id)).toEqual({ added: 2 });
  expect(outline.planned(db, storyId).map((c) => c.title)).toEqual(['Planned', 'Shown it', 'It answers']);
  expect(outline.planned(db, storyId).at(-1)!.beats).toBe('she speaks to it');
  expect(askRuns(db, storyId)[0]!.directions.map((d) => d.title)).toEqual(['A false kindness']);

  const second = askRuns(db, storyId)[0]!.directions[0]!;
  dismissDirection(db, second.id);
  expect(askRuns(db, storyId)).toEqual([]);

  const again = startAsk(db, ENV, storyId, { kind: 'ending', count: 2, lean: '' });
  await ended(db, again.generationId);
  expect(askRuns(db, storyId)).toHaveLength(1);
  dismissRun(db, storyId, again.runId);
  expect(askRuns(db, storyId)).toEqual([]);
});

test('an ending ask and its request are named as an ending', async () => {
  const { db, storyId, mock } = setup();
  const { generationId } = startAsk(db, ENV, storyId, { kind: 'ending', count: 2, lean: '' });
  await ended(db, generationId);
  const body = mock.requests[0]!.body as { messages: { role: string; content: string }[] };
  expect(body.messages.at(-1)!.content).toContain('come to an end in about 2 chapters');
  expect(askRuns(db, storyId)[0]!.kind).toBe('ending');
});

test('an unreadable reply and a reply cut off at the output limit are marked, with no directions', async () => {
  const unreadable = setup([streamed('I cannot plan this.')]);
  const u = startAsk(unreadable.db, ENV, unreadable.storyId, { kind: 'next', count: 2, lean: '' });
  await ended(unreadable.db, u.generationId);
  expect(unreadable.db.query('SELECT outcome FROM plan_runs WHERE id = ?').get(u.runId)).toEqual({ outcome: 'unreadable' });
  expect(askState(unreadable.db, unreadable.storyId).failure).toBe('unreadable');
  expect(askRuns(unreadable.db, unreadable.storyId)).toEqual([]);

  const cut = setup([streamed('I cannot plan this.', 8000)]);
  const c = startAsk(cut.db, ENV, cut.storyId, { kind: 'next', count: 2, lean: '' });
  await ended(cut.db, c.generationId);
  expect(cut.db.query('SELECT outcome FROM plan_runs WHERE id = ?').get(c.runId)).toEqual({ outcome: 'cut' });
  expect(askState(cut.db, cut.storyId).failure).toBe('cut');
});

test('a failed ask shows its error, and Stop ends a live one without directions', async () => {
  const failed = setup([{ status: 401, json: { error: { message: 'No auth credentials found' } } }]);
  const f = startAsk(failed.db, ENV, failed.storyId, { kind: 'next', count: 2, lean: '' });
  await ended(failed.db, f.generationId);
  const state = askState(failed.db, failed.storyId);
  expect(state.failure).toBe('error');
  expect(state.error).toContain('No auth credentials found');
  expect(askRuns(failed.db, failed.storyId)).toEqual([]);

  const slow = setup([{ stream: [{ delayMs: 400 }, chunk(DIRECTIONS_JSON), '[DONE]'] }]);
  const s = startAsk(slow.db, ENV, slow.storyId, { kind: 'next', count: 2, lean: '' });
  expect(askState(slow.db, slow.storyId).live).toBe(true);
  stopAsk(slow.db, slow.storyId);
  expect(await ended(slow.db, s.generationId)).toBe('aborted');
  expect(askState(slow.db, slow.storyId)).toMatchObject({ live: false, failure: null, error: null });
  expect(askRuns(slow.db, slow.storyId)).toEqual([]);
});

test('an ask refuses a bad count or a long lean, and a story-scoped run blocks it in plain words', async () => {
  const { db, storyId } = setup();
  expect((await refusal(() => startAsk(db, ENV, storyId, { kind: 'next', count: 1, lean: '' }))).status).toBe(400);
  expect((await refusal(() => startAsk(db, ENV, storyId, { kind: 'next', count: 7, lean: '' }))).status).toBe(400);
  expect((await refusal(() => startAsk(db, ENV, storyId, { kind: 'next', count: 2, lean: 'x'.repeat(501) }))).status).toBe(400);

  db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json) VALUES ('notes', ?, 1, 'streaming', '{}')").run(storyId);
  const busy = await refusal(() => startAsk(db, ENV, storyId, { kind: 'next', count: 2, lean: '' }));
  expect(busy).toEqual({ status: 409, message: NOTES_BUSY_TEXT, link: { href: `/stories/${storyId}/notes`, label: 'open the notes' } });
});

test('an ask needs a configured writer and room in its context', async () => {
  const { db, storyId } = setup();
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: null, model: null });
  const noWriter = await refusal(() => startAsk(db, ENV, storyId, { kind: 'next', count: 2, lean: '' }));
  expect(noWriter.status).toBe(400);
  expect(noWriter.link).toEqual({ href: '/settings/writer', label: 'open the writer settings' });

  const { db: db2, storyId: story2 } = setup();
  writerSettings.update(db2, writerSettings.global(db2).id, { context_length: 10 });
  const tooLong = await refusal(() => startAsk(db2, ENV, story2, { kind: 'next', count: 2, lean: '' }));
  expect(tooLong.status).toBe(400);
  expect(tooLong.message).toContain('tokens');
});


test('a second ask and a notes run are both refused while an ask is live', async () => {
  const { db, storyId } = setup([{ stream: [{ delayMs: 600 }, chunk(DIRECTIONS_JSON), '[DONE]'] }]);
  const first = startAsk(db, ENV, storyId, { kind: 'next', count: 2, lean: '' });
  expect(askState(db, storyId).live).toBe(true);

  const planLink = { href: `/stories/${storyId}/plan`, label: 'open the plan' };
  const second = await refusal(() => startAsk(db, ENV, storyId, { kind: 'next', count: 2, lean: '' }));
  expect(second).toEqual({ status: 409, message: PLAN_BUSY_TEXT, link: planLink });

  const connectionId = writerSettings.global(db).connection_id!;
  editorSettings.update(db, editorSettings.global(db).id, { connection_id: connectionId, model: 'editor-model' });
  const notes = await refusal(() => startNotesRun(db, ENV, storyId, { mode: 'distill' }, false));
  expect(notes).toEqual({ status: 409, message: PLAN_BUSY_TEXT, link: planLink });

  stopAsk(db, storyId);
  expect(await ended(db, first.generationId)).toBe('aborted');
});

test('an ask stored as unreadable is read again once its reply reads, and its directions appear', () => {
  const { db, storyId } = setup();
  // two runs as an older reader left them: one whose reply only lacks its last brackets, one that is prose
  const short = Number(db.query("INSERT INTO plan_runs (story_id, kind, lean, count, reply, outcome) VALUES (?, 'next', 'the fog', 3, ?, 'unreadable')").run(storyId, DIRECTIONS_JSON.slice(0, -2)).lastInsertRowid);
  const prose = Number(db.query("INSERT INTO plan_runs (story_id, kind, lean, count, reply, outcome) VALUES (?, 'next', '', 3, 'I cannot plan this.', 'unreadable')").run(storyId).lastInsertRowid);
  expect(askRuns(db, storyId)).toEqual([]);

  rereadUnreadable(db, storyId);
  rereadUnreadable(db, storyId); // a second pass adds nothing

  const asks = askRuns(db, storyId);
  expect(asks.map((a) => [a.id, a.lean, a.directions.map((d) => d.title)])).toEqual([[short, 'the fog', ['The device', 'A false kindness']]]);
  expect(db.query('SELECT outcome FROM plan_runs WHERE id = ?').get(prose)).toEqual({ outcome: 'unreadable' });
  expect(askState(db, storyId).failure).toBe('unreadable'); // the newest run is still the prose one
});
