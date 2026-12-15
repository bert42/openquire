import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections } from '../src/lib/server/connections/repo';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import { finishNotesRun, latestRun, pendingSuggestions, startNotesRun } from '../src/lib/server/notes/runs';
import { buildNotesMessages } from '../src/lib/server/notes/prompts';
import { editorSettings, writerSettings } from '../src/lib/server/models/settings';
import { castInputFor } from '../src/lib/server/cast/repo';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { drafts } from '../src/lib/server/workbench/drafts';
import { getGeneration, subscribe } from '../src/lib/server/workbench/generations';
import { threads } from '../src/lib/server/workbench/threads';
import { testDb } from './helpers/db';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';

setDefaultTimeout(20_000);

const ENV: Record<string, string | undefined> = {};
const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const NOTES = '## People\n- Mara keeps the ledger';
const chunk = (content: string) => ({ choices: [{ delta: { content } }] });
const streamed = (text: string, completion = 20): MockReply => ({
  stream: [chunk(text.slice(0, 10)), chunk(text.slice(10)), { choices: [], usage: { prompt_tokens: 100, completion_tokens: completion } }, '[DONE]'],
});

const SUGGESTIONS = {
  suggestions: [
    { op: 'add', section: 'People', old: '', new: '- Mara is alone at the light', reason: 'The keeper is gone.' },
    { op: 'replace', section: 'People', old: 'Mara keeps the ledger', new: 'Mara keeps the ledger and the lamp', reason: 'She lights it now.' },
    { op: 'remove', section: 'People', old: '- the keeper returns', reason: 'He does not.' },
  ],
};
const SUGGESTIONS_JSON = JSON.stringify(SUGGESTIONS);

/**
 * A story with notes, two chapters, and a mock editor answering with the queued replies in turn (then an empty list).
 */
function setup(opts: { replies?: MockReply[]; notes?: string } = {}) {
  const queue = [...(opts.replies ?? [])];
  const m = startMockOpenAI({ chat: () => queue.shift() ?? streamed('{"suggestions":[]}') });
  stops.push(m.stop);
  const db = testDb();
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Lighthouse', newCharacters: ['Mara'] });
  stories.update(db, LOCAL_OWNER_ID, storyId, { notes: opts.notes ?? NOTES });
  const one = chapters.add(db, storyId, 'Chapter one: the keeper has two lamps.', 'generated');
  chapters.add(db, storyId, 'Chapter two: the gulls arrive.', 'generated');
  const cid = connections.save(db, { name: 'Mock', baseUrl: m.url });
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: cid, model: 'writer-model' });
  editorSettings.update(db, editorSettings.global(db).id, { connection_id: cid, model: 'editor-model', context_length: 1000, max_tokens: 8000 });
  return { db, storyId, chapterId: one.id };
}

/** Resolves once the generation has ended (its onEnd has run by then). */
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
  return { status: e.status, message: e.message, code: e.extra?.code, count: e.extra?.count };
}

test('chapter mode stores the exact request buildNotesMessages gives', async () => {
  const { db, storyId, chapterId } = setup();
  const run = startNotesRun(db, ENV, storyId, { mode: 'chapter', chapterId }, false);
  await ended(db, run.generationId);
  const story = stories.byId(db, storyId)!;
  const settings = editorSettings.effective(db, storyId);
  const cast = castInputFor(db, storyId);
  const own = chapters.get(db, chapterId)!;
  const expected = buildNotesMessages({
    editorPrompt: settings.prompt,
    cast,
    userName: story.user_name,
    notes: story.notes,
    mode: 'chapter',
    chapters: [{ number: own.position, body: own.body }],
    laterExist: true,
  });
  expect(JSON.parse(getGeneration(db, run.generationId)!.request_json).messages).toEqual(expected);
  expect(latestRun(db, storyId)).toMatchObject({ id: run.runId, kind: 'chapter', chapter_id: chapterId });
});

test('a readable reply stores the suggestions and marks older pending ones skipped', async () => {
  const { db, storyId, chapterId } = setup({ replies: [streamed(SUGGESTIONS_JSON), streamed(JSON.stringify({ suggestions: [{ op: 'add', section: 'People', old: '', new: '- Mara has the lamp', reason: 'New fact.' }] }))] });
  const first = startNotesRun(db, ENV, storyId, { mode: 'chapter', chapterId }, false);
  await ended(db, first.generationId);
  expect(pendingSuggestions(db, storyId).map((s) => [s.seq, s.op, s.old_line, s.new_line, s.reason])).toEqual([
    [1, 'add', '', '- Mara is alone at the light', 'The keeper is gone.'],
    [2, 'replace', 'Mara keeps the ledger', 'Mara keeps the ledger and the lamp', 'She lights it now.'],
    [3, 'remove', '- the keeper returns', '', 'He does not.'],
  ]);
  const second = startNotesRun(db, ENV, storyId, { mode: 'chapter', chapterId }, true);
  await ended(db, second.generationId);
  expect(pendingSuggestions(db, storyId).map((s) => s.new_line)).toEqual(['- Mara has the lamp']);
  const states = db.query('SELECT state FROM notes_suggestions WHERE run_id = ? ORDER BY seq').all(first.runId) as { state: string }[];
  expect(states.map((s) => s.state)).toEqual(['skipped', 'skipped', 'skipped']);
});

test('an unreadable, a cut, an aborted and a failed run leave the older pending suggestions pending (Review Focus 5)', async () => {
  const { db, storyId, chapterId } = setup({
    replies: [
      streamed(SUGGESTIONS_JSON),
      streamed('I could not do that.'),
      streamed('half a repl', 8000),
      { stream: [chunk('Part'), { delayMs: 5000 }, chunk('.'), '[DONE]'] },
      { status: 500, json: { error: { message: 'boom' } } },
    ],
  });
  const first = startNotesRun(db, ENV, storyId, { mode: 'chapter', chapterId }, false);
  await ended(db, first.generationId);
  expect(pendingSuggestions(db, storyId)).toHaveLength(3);

  const unreadable = startNotesRun(db, ENV, storyId, { mode: 'chapter', chapterId }, true);
  await ended(db, unreadable.generationId);
  expect(latestRun(db, storyId)!.outcome).toBe('unreadable');
  expect(pendingSuggestions(db, storyId)).toHaveLength(3);

  const cut = startNotesRun(db, ENV, storyId, { mode: 'chapter', chapterId }, true);
  await ended(db, cut.generationId);
  expect(latestRun(db, storyId)!.outcome).toBe('cut');
  expect(pendingSuggestions(db, storyId)).toHaveLength(3);

  const aborted = startNotesRun(db, ENV, storyId, { mode: 'chapter', chapterId }, true);
  await Bun.sleep(50);
  const { abortGeneration } = await import('../src/lib/server/workbench/generations');
  abortGeneration(db, aborted.generationId);
  await ended(db, aborted.generationId);
  expect(latestRun(db, storyId)!.outcome).toBeNull();
  expect(pendingSuggestions(db, storyId)).toHaveLength(3);

  const failed = startNotesRun(db, ENV, storyId, { mode: 'chapter', chapterId }, true);
  await ended(db, failed.generationId);
  expect(latestRun(db, storyId)!.outcome).toBeNull();
  expect(pendingSuggestions(db, storyId)).toHaveLength(3);
});

test('finishNotesRun ignores a run that ended error or aborted', async () => {
  const { db, storyId, chapterId } = setup({ replies: [streamed(SUGGESTIONS_JSON)] });
  const run = startNotesRun(db, ENV, storyId, { mode: 'chapter', chapterId }, false);
  await ended(db, run.generationId);
  finishNotesRun(db, run.runId, 'error');
  expect(latestRun(db, storyId)!.outcome).toBe('ok');
  expect(pendingSuggestions(db, storyId)).toHaveLength(3);
});

test('the refusals: chapter, empty story, editor, context, live run and undecided suggestions', async () => {
  const { db, storyId, chapterId } = setup({ replies: [streamed('{"suggestions":[]}')] });
  expect(await refusal(() => startNotesRun(db, ENV, storyId, { mode: 'chapter', chapterId: chapterId + 100 }, false))).toEqual({
    status: 404,
    message: 'Chapter not found',
    code: undefined,
    count: undefined,
  });
  const emptyId = stories.create(db, LOCAL_OWNER_ID, { title: 'Empty', newCharacters: ['Nobody'] });
  expect(await refusal(() => startNotesRun(db, ENV, emptyId, { mode: 'distill' }, false))).toEqual({
    status: 400,
    message: 'There are no chapters to build notes from yet.',
    code: undefined,
    count: undefined,
  });

  editorSettings.update(db, editorSettings.global(db).id, { model: null });
  const configured = await refusal(() => startNotesRun(db, ENV, storyId, { mode: 'distill' }, false));
  expect(configured.status).toBe(400);
  expect(configured.message).toBe('Set a connection and model for the editor first');

  const { connectionId } = (() => {
    const row = db.query('SELECT id FROM connections').get() as { id: number };
    return { connectionId: row.id };
  })();
  editorSettings.update(db, editorSettings.global(db).id, { connection_id: connectionId, model: 'editor-model', context_length: 5 });
  const over = await refusal(() => startNotesRun(db, ENV, storyId, { mode: 'distill' }, false));
  expect(over.status).toBe(400);
  expect(over.message).toMatch(/^This needs about [\d,]+ tokens, but the editor model takes 5\. Choose a model with a larger context in the editor settings\.$/);
  editorSettings.update(db, editorSettings.global(db).id, { context_length: 1000 });

  const slow: MockReply = { stream: [chunk('Part'), { delayMs: 5000 }, chunk('.'), '[DONE]'] };
  const { db: db2, storyId: story2, chapterId: chapter2 } = setup({ replies: [slow, streamed(SUGGESTIONS_JSON)] });
  const live = startNotesRun(db2, ENV, story2, { mode: 'chapter', chapterId: chapter2 }, false);
  expect(await refusal(() => startNotesRun(db2, ENV, story2, { mode: 'distill' }, false))).toEqual({
    status: 409,
    message: 'The editor is still reading for the notes. Wait for it or press Stop.',
    code: undefined,
    count: undefined,
  });
  // wait until the slow reply is the one in flight before stopping it, so the queue keeps the next reply
  await new Promise<void>((resolve) => subscribe(db2, live.generationId, { onDelta: () => resolve(), onEnd: () => resolve() }));
  const { abortGeneration } = await import('../src/lib/server/workbench/generations');
  abortGeneration(db2, live.generationId);
  await ended(db2, live.generationId);

  const withPending = startNotesRun(db2, ENV, story2, { mode: 'chapter', chapterId: chapter2 }, false);
  await ended(db2, withPending.generationId);
  expect(await refusal(() => startNotesRun(db2, ENV, story2, { mode: 'distill' }, false))).toEqual({
    status: 409,
    message: 'There are 3 suggestions you have not decided on.',
    code: 'pending',
    count: 3,
  });
});

test('a notes run does not make the story thread busy, and a live draft generation does not refuse it', async () => {
  const slow: MockReply = { stream: [chunk('Part'), { delayMs: 5000 }, chunk('.'), '[DONE]'] };
  const { db, storyId, chapterId } = setup({ replies: [slow, streamed(SUGGESTIONS_JSON)] });
  const thread = threads.active(db, storyId);
  const draft = drafts.create(db, thread.id, 'guide');
  db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES ('draft', ?, ?, 'streaming', '{}')").run(thread.id, draft.id);
  const run = startNotesRun(db, ENV, storyId, { mode: 'chapter', chapterId }, false);
  expect(run.generationId).toBeGreaterThan(0);
  await Bun.sleep(50);
  const { abortGeneration } = await import('../src/lib/server/workbench/generations');
  abortGeneration(db, run.generationId);
  await ended(db, run.generationId);
});

test('distill sends every chapter in position order, with no later-chapters sentence', async () => {
  const { db, storyId } = setup();
  const run = startNotesRun(db, ENV, storyId, { mode: 'distill' }, false);
  await ended(db, run.generationId);
  const messages = JSON.parse(getGeneration(db, run.generationId)!.request_json).messages as { role: string; content: string }[];
  const user = messages.at(-1)!.content;
  expect(user).toContain('# The story so far\n\n## Chapter 1\nChapter one: the keeper has two lamps.\n\n## Chapter 2\nChapter two: the gulls arrive.');
  expect(user).not.toContain('Later chapters exist');
  expect(latestRun(db, storyId)).toMatchObject({ kind: 'distill', chapter_id: null });
});

test('a trashed chapter cannot be read from', async () => {
  const { db, storyId, chapterId } = setup();
  chapters.remove(db, chapterId);
  expect((await refusal(() => startNotesRun(db, ENV, storyId, { mode: 'chapter', chapterId }, false))).message).toBe('Chapter not found');
});
