import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections } from '../src/lib/server/connections/repo';
import { createData } from '../src/lib/server/data';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import { editorSettings, writerSettings } from '../src/lib/server/models/settings';
import { characters } from '../src/lib/server/characters/repo';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { workbenchState } from '../src/lib/server/workbench/actions';
import { getGeneration, subscribe } from '../src/lib/server/workbench/generations';
import { testDb } from './helpers/db';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';

setDefaultTimeout(20_000);

const ENV: Record<string, string | undefined> = {};
const OTHER = LOCAL_OWNER_ID + 1;
const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const NOTES = '## People\n\n- Mara keeps the ledger\n- the keeper is gone\n';
const SUGGESTIONS = {
  suggestions: [
    { op: 'add', section: 'People', old: '', new: '- The lamp is lit.', reason: 'She lights it.' },
    { op: 'replace', section: 'People', old: 'Mara keeps the ledger', new: 'Mara keeps the ledger and the lamp', reason: 'She tends both.' },
    { op: 'remove', section: 'People', old: '- the keeper is gone', reason: 'Mara is alone now.' },
  ],
};
const SUGGESTIONS_JSON = JSON.stringify(SUGGESTIONS);
const chunk = (content: string) => ({ choices: [{ delta: { content } }] });
const streamed = (text: string, completion = 20): MockReply => ({
  stream: [chunk(text.slice(0, 10)), chunk(text.slice(10)), { choices: [], usage: { prompt_tokens: 100, completion_tokens: completion } }, '[DONE]'],
});

/** A story with notes, two chapters and a mock editor answering with the queued replies. */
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
  return { db, data: createData(db, ENV), storyId, chapterId: one.id };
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
async function refusal(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err) => err,
  );
  if (!(e instanceof UserError)) throw new Error(`expected a refusal, got ${e}`);
  return { status: e.status, message: e.message };
}

/**
 * Sets up a story whose newest notes run holds the three suggestions, and loads its state.
 */
async function withSuggestions(opts: { notes?: string } = {}) {
  const env = setup({ replies: [streamed(SUGGESTIONS_JSON)], ...opts });
  const run = await env.data.notes.suggest(LOCAL_OWNER_ID, env.chapterId, false);
  await ended(env.db, run.generationId);
  const state = (await env.data.notes.state(LOCAL_OWNER_ID, env.storyId))!;
  const idOf = (n: number) => state.suggestions.find((s) => s.n === n)!.id;
  return { ...env, state, idOf };
}

test('state: the newest run, its suggestions, counts and editor', async () => {
  const { state, storyId } = await withSuggestions();
  expect(state.story).toEqual({ id: storyId, title: 'The Lighthouse', notes: NOTES });
  expect(state.run).toMatchObject({ kind: 'chapter', outcome: 'ok', found: 3, reply: null });
  expect(state.run!.generation).toMatchObject({ status: 'done', live: false });
  expect(state.run!.chapter).toEqual({ id: expect.any(Number), number: 1 });
  expect(state.suggestions.map((s) => [s.n, s.op, s.section, s.old, s.next, s.reason, s.state, s.applicable])).toEqual([
    [1, 'add', 'People', '', '- The lamp is lit.', 'She lights it.', 'pending', true],
    [2, 'replace', 'People', 'Mara keeps the ledger', 'Mara keeps the ledger and the lamp', 'She tends both.', 'pending', true],
    [3, 'remove', 'People', '- the keeper is gone', '', 'Mara is alone now.', 'pending', true],
  ]);
  expect(state.counts).toEqual({ pending: 3, applied: 0, skipped: 0 });
  expect(state.snapshots).toEqual([]);
  expect(state.restore).toBeNull();
  expect(state.chapters.map((c) => [c.number, c.title])).toEqual([
    [1, 'Chapter 1'],
    [2, 'Chapter 2'],
  ]);
  expect(state.editor.configured).toBe(true);
  expect(state.editor.settingsHref).toBe('/settings/editor');
});

test('apply add, replace and remove write through to stories.notes, with one snapshot for the run', async () => {
  const { db, data, storyId, state, idOf } = await withSuggestions();
  await data.notes.apply(LOCAL_OWNER_ID, idOf(1));
  expect(stories.byId(db, storyId)!.notes).toBe('## People\n\n- Mara keeps the ledger\n- the keeper is gone\n- The lamp is lit.\n');
  await data.notes.apply(LOCAL_OWNER_ID, idOf(2));
  expect(stories.byId(db, storyId)!.notes).toContain('- Mara keeps the ledger and the lamp\n');
  const afterTwo = stories.byId(db, storyId)!.notes;
  await data.notes.apply(LOCAL_OWNER_ID, idOf(3));
  expect(stories.byId(db, storyId)!.notes).toBe(afterTwo.replace('- the keeper is gone\n', ''));
  const runs = db.query('SELECT snapshot_id, notes_after FROM notes_runs').all() as { snapshot_id: number; notes_after: string }[];
  expect(runs).toHaveLength(1);
  expect(runs[0]!.snapshot_id).not.toBeNull();
  expect(runs[0]!.notes_after).toBe(stories.byId(db, storyId)!.notes);
  expect(db.query('SELECT COUNT(*) AS n FROM notes_snapshots').get()).toEqual({ n: 1 });
  const s = (await data.notes.state(LOCAL_OWNER_ID, storyId))!;
  expect(s.counts).toEqual({ pending: 0, applied: 3, skipped: 0 });
  expect(s.snapshots).toEqual([{ id: runs[0]!.snapshot_id, createdAt: expect.any(String), reason: 'suggestions', current: false }]);
  expect(s.restore).toEqual({ snapshotId: runs[0]!.snapshot_id, changedSince: false });
  expect(state.suggestions.map((x) => x.state)).toEqual(['pending', 'pending', 'pending']);
});

test('an edited apply writes the edited line and keeps the marker', async () => {
  const { db, data, storyId, idOf } = await withSuggestions();
  await data.notes.apply(LOCAL_OWNER_ID, idOf(2), 'Mara keeps the lamp alone.');
  expect(stories.byId(db, storyId)!.notes).toContain('- Mara keeps the lamp alone.\n');
  const row = db.query('SELECT new_line FROM notes_suggestions WHERE seq = 2').get() as { new_line: string };
  expect(row.new_line).toBe('Mara keeps the lamp alone.');
  expect((await refusal(data.notes.apply(LOCAL_OWNER_ID, idOf(1), '   ')))).toEqual({ status: 400, message: 'The new line is empty.' });
});

test('a line a hand edit took away cannot be applied; the screen says so and the server writes nothing (Review Focus 2)', async () => {
  const { db, data, storyId, idOf } = await withSuggestions();
  stories.update(db, LOCAL_OWNER_ID, storyId, { notes: NOTES.replace('Mara keeps the ledger\n', '') });
  const before = stories.byId(db, storyId)!.notes;
  const s = (await data.notes.state(LOCAL_OWNER_ID, storyId))!;
  expect(s.suggestions.find((x) => x.n === 2)!.applicable).toBe(false);
  expect(await refusal(data.notes.apply(LOCAL_OWNER_ID, idOf(2)))).toEqual({ status: 409, message: 'This line is no longer in the notes.' });
  expect(stories.byId(db, storyId)!.notes).toBe(before);
  expect(db.query("SELECT COUNT(*) AS n FROM notes_snapshots").get()).toEqual({ n: 0 });
});

test('the same suggestion applied twice changes the notes once (Review Focus 4)', async () => {
  const { db, data, storyId, idOf } = await withSuggestions();
  await data.notes.apply(LOCAL_OWNER_ID, idOf(2));
  const after = stories.byId(db, storyId)!.notes;
  expect(await refusal(data.notes.apply(LOCAL_OWNER_ID, idOf(2)))).toEqual({ status: 409, message: 'This suggestion was already applied.' });
  expect(stories.byId(db, storyId)!.notes).toBe(after);
  expect(after.split('Mara keeps the ledger and the lamp').length - 1).toBe(1);
  await data.notes.skip(LOCAL_OWNER_ID, idOf(1));
  expect(await refusal(data.notes.skip(LOCAL_OWNER_ID, idOf(1)))).toEqual({ status: 409, message: 'This suggestion was skipped.' });
});

test('applyAll applies the applicable ones in order and leaves a lost line pending', async () => {
  const { db, data, storyId, idOf } = await withSuggestions();
  stories.update(db, LOCAL_OWNER_ID, storyId, { notes: NOTES.replace('- the keeper is gone\n', '') });
  expect(await data.notes.applyAll(LOCAL_OWNER_ID, storyId)).toEqual({ applied: 2, left: 1 });
  const notes = stories.byId(db, storyId)!.notes;
  expect(notes).toContain('- The lamp is lit.');
  expect(notes).toContain('- Mara keeps the ledger and the lamp');
  const left = (await data.notes.state(LOCAL_OWNER_ID, storyId))!.suggestions.find((x) => x.n === 3)!;
  expect(left).toMatchObject({ id: idOf(3), state: 'pending', applicable: false });
  expect(db.query('SELECT COUNT(*) AS n FROM notes_snapshots').get()).toEqual({ n: 1 });
});

test('restore brings the notes back, and restoring its own snapshot brings the newer notes back', async () => {
  const { db, data, storyId, idOf } = await withSuggestions();
  await data.notes.applyAll(LOCAL_OWNER_ID, storyId);
  const applied = stories.byId(db, storyId)!.notes;
  const snapshot = (await data.notes.state(LOCAL_OWNER_ID, storyId))!.restore!.snapshotId;
  await data.notes.restore(LOCAL_OWNER_ID, snapshot);
  expect(stories.byId(db, storyId)!.notes).toBe(NOTES);
  const s = (await data.notes.state(LOCAL_OWNER_ID, storyId))!;
  expect(s.snapshots.map((x) => [x.reason, x.current])).toEqual([
    ['restore', false],
    ['suggestions', true],
  ]);
  await data.notes.restore(LOCAL_OWNER_ID, s.snapshots[0]!.id);
  expect(stories.byId(db, storyId)!.notes).toBe(applied);
  expect((await data.notes.state(LOCAL_OWNER_ID, storyId))!.snapshots.map((x) => x.current)).toEqual([false, true, false]);
  expect(idOf(1)).toBeGreaterThan(0);
});

test('changedSince follows a hand edit after an apply', async () => {
  const { db, data, storyId, idOf } = await withSuggestions();
  await data.notes.apply(LOCAL_OWNER_ID, idOf(1));
  expect((await data.notes.state(LOCAL_OWNER_ID, storyId))!.restore!.changedSince).toBe(false);
  stories.update(db, LOCAL_OWNER_ID, storyId, { notes: stories.byId(db, storyId)!.notes + 'Hand edit.\n' });
  const s = (await data.notes.state(LOCAL_OWNER_ID, storyId))!;
  expect(s.restore!.changedSince).toBe(true);
  expect(s.snapshots.every((x) => !x.current)).toBe(true);
});

test('state after an unreadable run shows its reply and keeps the older pending suggestions', async () => {
  const { db, data, storyId, chapterId } = setup({ replies: [streamed(SUGGESTIONS_JSON), streamed('I could not do that.')] });
  const first = await data.notes.suggest(LOCAL_OWNER_ID, chapterId, false);
  await ended(db, first.generationId);
  const second = await data.notes.distill(LOCAL_OWNER_ID, storyId, true);
  await ended(db, second.generationId);
  const s = (await data.notes.state(LOCAL_OWNER_ID, storyId))!;
  expect(s.run).toMatchObject({ id: second.runId, kind: 'distill', outcome: 'unreadable', reply: 'I could not do that.', found: null });
  expect(s.suggestions).toHaveLength(3);
  expect(s.counts).toEqual({ pending: 3, applied: 0, skipped: 0 });
});

test('notesPending in the workbench state rises with a run and falls as suggestions are decided', async () => {
  const { db, data, storyId, idOf } = await withSuggestions();
  expect(workbenchState(db, LOCAL_OWNER_ID, storyId)!.story.notesPending).toBe(3);
  await data.notes.apply(LOCAL_OWNER_ID, idOf(1));
  expect(workbenchState(db, LOCAL_OWNER_ID, storyId)!.story.notesPending).toBe(2);
  await data.notes.skip(LOCAL_OWNER_ID, idOf(2));
  expect(workbenchState(db, LOCAL_OWNER_ID, storyId)!.story.notesPending).toBe(1);
});

test('every notes method refuses a foreign owner and changes nothing', async () => {
  const { data, storyId, chapterId, idOf } = await withSuggestions();
  const snapshot = data.notes.applyAll(LOCAL_OWNER_ID, storyId).then(async () => (await data.notes.state(LOCAL_OWNER_ID, storyId))!.restore!.snapshotId);
  const snapId = await snapshot;
  const before = JSON.stringify(await data.notes.state(LOCAL_OWNER_ID, storyId));
  expect(await data.notes.state(OTHER, storyId)).toBeNull();
  expect(await refusal(data.notes.suggest(OTHER, chapterId, true))).toEqual({ status: 404, message: 'Chapter not found' });
  expect(await refusal(data.notes.distill(OTHER, storyId, true))).toEqual({ status: 404, message: 'Story not found' });
  expect(await refusal(data.notes.apply(OTHER, idOf(3)))).toEqual({ status: 404, message: 'Suggestion not found' });
  expect(await refusal(data.notes.skip(OTHER, idOf(3)))).toEqual({ status: 404, message: 'Suggestion not found' });
  expect(await refusal(data.notes.applyAll(OTHER, storyId))).toEqual({ status: 404, message: 'Story not found' });
  expect(await refusal(data.notes.restore(OTHER, snapId))).toEqual({ status: 404, message: 'Snapshot not found' });
  expect(JSON.stringify(await data.notes.state(LOCAL_OWNER_ID, storyId))).toBe(before);
});
