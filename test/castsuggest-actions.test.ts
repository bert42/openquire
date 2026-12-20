import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections } from '../src/lib/server/connections/repo';
import { createData } from '../src/lib/server/data';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import { editorSettings, writerSettings } from '../src/lib/server/models/settings';
import { cast } from '../src/lib/server/cast/repo';
import { characters } from '../src/lib/server/characters/repo';
import { remove as removeCharacter } from '../src/lib/server/characters/service';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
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

const chunk = (content: string) => ({ choices: [{ delta: { content } }] });
const streamed = (text: string, completion = 20): MockReply => ({
  stream: [chunk(text.slice(0, 10)), chunk(text.slice(10)), { choices: [], usage: { prompt_tokens: 100, completion_tokens: completion } }, '[DONE]'],
});
const slow: MockReply = { stream: [chunk('Part'), { delayMs: 5000 }, chunk('.'), '[DONE]'] };

/** One suggestion of a reply. */
type S = { character: string; field: string; op: string; old?: string; new?: string; reason?: string; chapter?: number };
const reply = (...suggestions: S[]) => streamed(JSON.stringify({ suggestions: suggestions.map((s) => ({ reason: 'Because.', chapter: 2, ...s })) }));

const SET: S[] = [
  { character: 'Mara', field: 'personality', op: 'add', new: 'Grief made her hard.' },
  { character: 'Mara', field: 'looks', op: 'replace', old: 'Tall.', new: 'Tall, with a burnt left hand.' },
  { character: 'Mara', field: 'voice', op: 'remove', old: 'Low.' },
  { character: 'mara', field: 'story', op: 'add', new: 'She knows the keeper drowned.' },
  { character: 'Ivo Brand', field: 'voice', op: 'replace', old: 'Loud.', new: 'Hushed.' },
];

/** A story with Mara and Ivo Brand, a second story that also has Mara, two chapters, and a mock editor. */
function setup(opts: { replies?: MockReply[] } = {}) {
  const queue = [...(opts.replies ?? [])];
  const m = startMockOpenAI({ chat: () => queue.shift() ?? streamed('{"suggestions":[]}') });
  stops.push(m.stop);
  const db = testDb();
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Lighthouse', newCharacters: ['Mara', 'Ivo Brand'] });
  const [mara, ivo] = cast.list(db, storyId).map((c) => c.characterId) as [number, number];
  const otherStory = stories.create(db, LOCAL_OWNER_ID, { title: 'The Harbour', cast: [mara] });
  characters.update(db, mara, { personality: 'Calm.', looks: 'Tall.', voice: 'Low. Even.' });
  characters.update(db, ivo, { voice: 'Loud. Quick.' });
  cast.setLayer(db, storyId, mara, 'Keeps the light.');
  cast.setLayer(db, otherStory, mara, 'Sells fish.');
  chapters.add(db, storyId, 'Chapter one: the keeper has two lamps.', 'generated');
  chapters.add(db, storyId, 'Chapter two: the rope burns.', 'generated');
  chapters.add(db, otherStory, 'The harbour wakes.', 'generated');
  const cid = connections.save(db, { name: 'Mock', baseUrl: m.url });
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: cid, model: 'writer-model' });
  editorSettings.update(db, editorSettings.global(db).id, { connection_id: cid, model: 'editor-model', context_length: 4000, max_tokens: 8000 });
  return { db, data: createData(db, ENV), storyId, otherStory, mara, ivo };
}

/** Resolves once the generation has ended (its onEnd has run by then). */
function ended(db: Database, id: number): Promise<string> {
  return new Promise((resolve) => {
    const row = getGeneration(db, id)!;
    if (!['pending', 'streaming'].includes(row.status)) return resolve(row.status);
    subscribe(db, id, { onDelta() {}, onEnd: (s) => resolve(s) });
  });
}

/** The refusal of a promise, as status and message. */
async function refusal(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err) => err,
  );
  if (!(e instanceof UserError)) throw new Error(`expected a refusal, got ${e}`);
  return { status: e.status, message: e.message };
}

/** Mara's four texts in a story. */
function texts(db: Database, storyId: number, characterId: number) {
  const c = characters.get(db, characterId);
  const layer = cast.list(db, storyId).find((m) => m.characterId === characterId)?.layer ?? null;
  return { personality: c.personality, looks: c.looks, voice: c.voice, layer };
}

/** A story whose newest cast run holds the given suggestions (SET by default), and its state. */
async function withSuggestions(list: S[] = SET, env = setup({ replies: [reply(...list)] })) {
  const run = await env.data.castSuggestions.suggest(LOCAL_OWNER_ID, env.storyId, false);
  await ended(env.db, run.generationId);
  const state = await env.data.castSuggestions.state(LOCAL_OWNER_ID, env.storyId);
  const idOf = (n: number) => state.suggestions[n - 1]!.id;
  return { ...env, run, state, idOf };
}

const CANNOT = 'This passage is no longer in the text, so the change cannot be applied.';
const GONE_MEMBER = "This character is no longer in the story's cast.";

test('state: configured, newest chapter, last read, the run, the suggestions with where they land, counts and history', async () => {
  const before = setup();
  const empty = await before.data.castSuggestions.state(LOCAL_OWNER_ID, before.storyId);
  expect(empty).toEqual({ configured: true, settingsHref: '/settings/editor', newest: { id: expect.any(Number), number: 2 }, lastRead: null, run: null, suggestions: [], counts: { pending: 0, applied: 0, skipped: 0 }, people: [], history: [] });
  editorSettings.setOverride(before.db, before.storyId, true);
  expect((await before.data.castSuggestions.state(LOCAL_OWNER_ID, before.storyId)).settingsHref).toBe(`/stories/${before.storyId}/editor`);

  const { state, mara, ivo, run } = await withSuggestions();
  expect(state.lastRead).toBe(2);
  expect(state.run).toMatchObject({ id: run.runId, kind: 'chapter', outcome: 'ok', readTo: 2, found: 5, reply: null, reasoning: '' });
  expect(state.run!.generation).toMatchObject({ status: 'done', live: false });
  expect(state.suggestions.map((s) => [s.characterId, s.characterName, s.field, s.op, s.old, s.new, s.chapter, s.state, s.applicable, s.shared, s.alsoIn])).toEqual([
    [mara, 'Mara', 'personality', 'add', '', 'Grief made her hard.', 2, 'pending', true, true, ['The Harbour']],
    [mara, 'Mara', 'looks', 'replace', 'Tall.', 'Tall, with a burnt left hand.', 2, 'pending', true, true, ['The Harbour']],
    [mara, 'Mara', 'voice', 'remove', 'Low.', '', 2, 'pending', true, true, ['The Harbour']],
    [mara, 'Mara', 'story', 'add', '', 'She knows the keeper drowned.', 2, 'pending', true, false, []],
    [ivo, 'Ivo Brand', 'voice', 'replace', 'Loud.', 'Hushed.', 2, 'pending', true, true, []],
  ]);
  expect(state.suggestions[0]!.reason).toBe('Because.');
  expect(state.counts).toEqual({ pending: 5, applied: 0, skipped: 0 });
  expect(state.history).toEqual([]);
});

test('apply writes each of the four texts, with one snapshot per character for the run, stored on each applied suggestion', async () => {
  const { db, data, storyId, otherStory, mara, ivo, idOf } = await withSuggestions();
  for (const n of [1, 2, 3, 4, 5]) await data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(n));
  expect(texts(db, storyId, mara)).toEqual({
    personality: 'Calm. Grief made her hard.',
    looks: 'Tall, with a burnt left hand.',
    voice: 'Even.',
    layer: 'Keeps the light. She knows the keeper drowned.',
  });
  expect(texts(db, storyId, ivo).voice).toBe('Hushed. Quick.');
  // the shared sheet changed in the other story too; its own layer did not
  expect(texts(db, otherStory, mara)).toMatchObject({ looks: 'Tall, with a burnt left hand.', layer: 'Sells fish.' });

  const snaps = db.query('SELECT id, story_id, character_id, personality, looks, voice, layer, reason FROM cast_snapshots ORDER BY id').all() as ({ id: number; character_id: number } & Record<string, unknown>)[];
  expect(snaps).toEqual([
    { id: expect.any(Number), story_id: storyId, character_id: mara, personality: 'Calm.', looks: 'Tall.', voice: 'Low. Even.', layer: 'Keeps the light.', reason: 'suggestions' },
    { id: expect.any(Number), story_id: storyId, character_id: ivo, personality: '', looks: '', voice: 'Loud. Quick.', layer: '', reason: 'suggestions' },
  ]);
  const onRows = (db.query('SELECT snapshot_id FROM cast_suggestions ORDER BY seq').all() as { snapshot_id: number }[]).map((r) => r.snapshot_id);
  expect(onRows).toEqual([snaps[0]!.id, snaps[0]!.id, snaps[0]!.id, snaps[0]!.id, snaps[1]!.id]);

  const s = await data.castSuggestions.state(LOCAL_OWNER_ID, storyId);
  expect(s.counts).toEqual({ pending: 0, applied: 5, skipped: 0 });
  expect(s.history).toEqual([
    { id: snaps[1]!.id, characterId: ivo, characterName: 'Ivo Brand', reason: 'suggestions', createdAt: expect.any(String), changedSince: false },
    { id: snaps[0]!.id, characterId: mara, characterName: 'Mara', reason: 'suggestions', createdAt: expect.any(String), changedSince: false },
  ]);
});

test('skip, and a decided suggestion cannot be applied or skipped again', async () => {
  const { db, data, storyId, mara, idOf } = await withSuggestions();
  await data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(2));
  const after = texts(db, storyId, mara);
  expect(await refusal(data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(2)))).toEqual({ status: 409, message: 'This suggestion was already applied.' });
  expect(texts(db, storyId, mara)).toEqual(after);
  await data.castSuggestions.skip(LOCAL_OWNER_ID, idOf(1));
  expect(await refusal(data.castSuggestions.skip(LOCAL_OWNER_ID, idOf(1)))).toEqual({ status: 409, message: 'This suggestion was skipped.' });
  expect(await refusal(data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(1)))).toEqual({ status: 409, message: 'This suggestion was skipped.' });
  expect((await data.castSuggestions.state(LOCAL_OWNER_ID, storyId)).counts).toEqual({ pending: 3, applied: 1, skipped: 1 });
});

test('a passage quoted with the filled name maps back to the raw text; one that cannot be mapped is refused and changes nothing (Review Focus 1)', async () => {
  const env = setup({
    replies: [
      reply(
        { character: 'Mara', field: 'personality', op: 'replace', old: 'Mara trusts Ann.', new: '{{char}} trusts nobody.' },
        { character: 'Mara', field: 'looks', op: 'remove', old: 'ra hides' },
        { character: 'Mara', field: 'looks', op: 'replace', old: 'her scar', new: 'her burnt hand' },
      ),
    ],
  });
  stories.update(env.db, LOCAL_OWNER_ID, env.storyId, { user_name: 'Ann' });
  characters.update(env.db, env.mara, { personality: 'Calm. {{char}} trusts {{user}}.', looks: '{{char}} hides her scar.' });
  const { db, data, storyId, mara, idOf, state } = await withSuggestions(undefined, env);
  expect(state.suggestions.map((s) => s.applicable)).toEqual([true, false, true]);
  await data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(1));
  expect(characters.get(db, mara).personality).toBe('Calm. {{char}} trusts nobody.');
  expect(await refusal(data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(2)))).toEqual({ status: 409, message: CANNOT });
  expect(characters.get(db, mara).looks).toBe('{{char}} hides her scar.');
  await data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(3));
  expect(characters.get(db, mara).looks).toBe('{{char}} hides her burnt hand.');
  expect((await data.castSuggestions.state(LOCAL_OWNER_ID, storyId)).counts).toEqual({ pending: 1, applied: 2, skipped: 0 });
});

test('the same character in two stories: an apply from one makes the other story\'s suggestion on the old text unappliable, without a crash (Review Focus 2)', async () => {
  const env = setup({
    replies: [
      reply({ character: 'Mara', field: 'looks', op: 'replace', old: 'Tall.', new: 'Tall and scarred.' }),
      reply({ character: 'Mara', field: 'looks', op: 'replace', old: 'Tall.', new: 'Tall and grey.' }, { character: 'Mara', field: 'story', op: 'add', new: 'Owns the boat.' }),
    ],
  });
  const a = await withSuggestions(undefined, env);
  const b = await env.data.castSuggestions.suggest(LOCAL_OWNER_ID, env.otherStory, false);
  await ended(env.db, b.generationId);
  const bState = await env.data.castSuggestions.state(LOCAL_OWNER_ID, env.otherStory);
  expect(bState.suggestions.map((s) => [s.applicable, s.alsoIn])).toEqual([
    [true, ['The Lighthouse']],
    [true, []],
  ]);

  await env.data.castSuggestions.apply(LOCAL_OWNER_ID, a.idOf(1));
  expect(characters.get(env.db, env.mara).looks).toBe('Tall and scarred.');
  const bAfter = await env.data.castSuggestions.state(LOCAL_OWNER_ID, env.otherStory);
  expect(bAfter.suggestions.map((s) => s.applicable)).toEqual([false, true]);
  expect(await refusal(env.data.castSuggestions.apply(LOCAL_OWNER_ID, bAfter.suggestions[0]!.id))).toEqual({ status: 409, message: CANNOT });
  expect(await env.data.castSuggestions.applyAll(LOCAL_OWNER_ID, env.otherStory)).toEqual({ applied: 1, left: 1 });
  expect(texts(env.db, env.otherStory, env.mara)).toMatchObject({ looks: 'Tall and scarred.', layer: 'Sells fish. Owns the boat.' });
  expect(texts(env.db, env.storyId, env.mara).layer).toBe('Keeps the light.');
});

test('a member taken out of the cast: her suggestions cannot be applied and say so; applyAll leaves them pending (Review Focus 3)', async () => {
  const { db, data, storyId, mara, ivo, idOf } = await withSuggestions();
  cast.remove(db, storyId, mara);
  const s = await data.castSuggestions.state(LOCAL_OWNER_ID, storyId);
  expect(s.suggestions.map((x) => x.applicable)).toEqual([false, false, false, false, true]);
  const before = characters.get(db, mara);
  expect(await refusal(data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(2)))).toEqual({ status: 409, message: GONE_MEMBER });
  expect(await data.castSuggestions.applyAll(LOCAL_OWNER_ID, storyId)).toEqual({ applied: 1, left: 4 });
  expect(characters.get(db, mara)).toEqual(before);
  expect(characters.get(db, ivo).voice).toBe('Hushed. Quick.');
});

test('a character deleted with pending suggestions: they go with her, the state loads and an apply says the suggestion is gone (Review Focus 3)', async () => {
  const { db, data, storyId, mara, idOf } = await withSuggestions();
  await data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(1));
  const maraId = idOf(2);
  removeCharacter(db, LOCAL_OWNER_ID, mara);
  const s = await data.castSuggestions.state(LOCAL_OWNER_ID, storyId);
  expect(s.suggestions.map((x) => x.characterName)).toEqual(['Ivo Brand']);
  expect(s.history).toEqual([]);
  expect(await refusal(data.castSuggestions.apply(LOCAL_OWNER_ID, maraId))).toEqual({ status: 409, message: 'This suggestion is gone; reload the page' });
  expect(await data.castSuggestions.applyAll(LOCAL_OWNER_ID, storyId)).toEqual({ applied: 1, left: 0 });
});

test('only the newest ok run can be applied', async () => {
  const { db, data, storyId, idOf, run } = await withSuggestions();
  db.query("INSERT INTO cast_runs (story_id, kind, read_to, outcome) VALUES (?, 'distill', 2, 'ok')").run(storyId);
  expect(await refusal(data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(1)))).toEqual({ status: 409, message: 'These suggestions were replaced by a newer run; reload the page' });
  expect(db.query("SELECT COUNT(*) AS n FROM cast_suggestions WHERE run_id = ? AND state = 'pending'").get(run.runId)).toEqual({ n: 5 });
});

test('applyAll: seq order, each on the text the previous left, one snapshot per character, unappliable ones left pending', async () => {
  const { db, data, storyId, mara, ivo } = await withSuggestions([
    { character: 'Mara', field: 'looks', op: 'replace', old: 'Tall.', new: 'Tall and scarred.' },
    { character: 'Mara', field: 'looks', op: 'replace', old: 'scarred', new: 'badly scarred' },
    { character: 'Mara', field: 'voice', op: 'remove', old: 'Gone words.' },
    { character: 'Ivo Brand', field: 'story', op: 'add', new: 'Rows the boat.' },
  ]);
  expect(await data.castSuggestions.applyAll(LOCAL_OWNER_ID, storyId)).toEqual({ applied: 3, left: 1 });
  expect(texts(db, storyId, mara)).toMatchObject({ looks: 'Tall and badly scarred.', voice: 'Low. Even.' });
  expect(texts(db, storyId, ivo).layer).toBe('Rows the boat.');
  expect(db.query('SELECT character_id, looks, voice FROM cast_snapshots ORDER BY id').all()).toEqual([
    { character_id: mara, looks: 'Tall.', voice: 'Low. Even.' },
    { character_id: ivo, looks: '', voice: 'Loud. Quick.' },
  ]);
  const s = await data.castSuggestions.state(LOCAL_OWNER_ID, storyId);
  expect(s.suggestions.map((x) => [x.state, x.applicable])).toEqual([
    ['applied', false],
    ['applied', true], // "scarred" is still in "badly scarred"
    ['pending', false],
    ['applied', true], // an add can always be applied again; its state says it was
  ]);
  expect(await data.castSuggestions.applyAll(LOCAL_OWNER_ID, storyId)).toEqual({ applied: 0, left: 1 });
  expect(db.query('SELECT COUNT(*) AS n FROM cast_snapshots').get()).toEqual({ n: 2 });
});

test('restore puts the four texts back after snapshotting them, leaves suggestion states, and can itself be undone', async () => {
  const { db, data, storyId, otherStory, mara, idOf } = await withSuggestions();
  for (const n of [1, 2, 3, 4]) await data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(n));
  const applied = texts(db, storyId, mara);
  const snap = (await data.castSuggestions.state(LOCAL_OWNER_ID, storyId)).history[0]!;
  await data.castSuggestions.restore(LOCAL_OWNER_ID, snap.id);
  expect(texts(db, storyId, mara)).toEqual({ personality: 'Calm.', looks: 'Tall.', voice: 'Low. Even.', layer: 'Keeps the light.' });
  expect(texts(db, otherStory, mara).layer).toBe('Sells fish.');
  const s = await data.castSuggestions.state(LOCAL_OWNER_ID, storyId);
  expect(s.counts).toEqual({ pending: 1, applied: 4, skipped: 0 });
  expect(s.history.map((h) => [h.characterName, h.reason, h.changedSince])).toEqual([
    ['Mara', 'restore', false],
    ['Mara', 'suggestions', false],
  ]);
  await data.castSuggestions.restore(LOCAL_OWNER_ID, s.history[0]!.id);
  expect(texts(db, storyId, mara)).toEqual(applied);
});

test('changedSince follows a hand edit after an apply, and restore still snapshots first (Review Focus 5)', async () => {
  const { db, data, storyId, mara, idOf } = await withSuggestions();
  await data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(1));
  expect((await data.castSuggestions.state(LOCAL_OWNER_ID, storyId)).history[0]!.changedSince).toBe(false);
  characters.update(db, mara, { looks: 'Tall. Edited by hand.' });
  const s = await data.castSuggestions.state(LOCAL_OWNER_ID, storyId);
  expect(s.history[0]!.changedSince).toBe(true);
  await data.castSuggestions.restore(LOCAL_OWNER_ID, s.history[0]!.id);
  expect(characters.get(db, mara).looks).toBe('Tall.');
  const after = await data.castSuggestions.state(LOCAL_OWNER_ID, storyId);
  expect(after.history[0]!.reason).toBe('restore');
  expect(db.query("SELECT looks, personality FROM cast_snapshots WHERE reason = 'restore'").get()).toEqual({ looks: 'Tall. Edited by hand.', personality: 'Calm. Grief made her hard.' });
  // a layer edit counts too
  await data.castSuggestions.restore(LOCAL_OWNER_ID, after.history[0]!.id);
  cast.setLayer(db, storyId, mara, 'Hand-edited layer.');
  expect((await data.castSuggestions.state(LOCAL_OWNER_ID, storyId)).history[0]!.changedSince).toBe(true);
});

test('a hand edit between two applies of one run still counts as changed since: restore warns', async () => {
  for (const viaAll of [false, true]) {
    const { db, data, storyId, mara, idOf } = await withSuggestions();
    await data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(1));
    characters.update(db, mara, { voice: 'Low. Even. Hoarse by hand.' });
    if (viaAll) await data.castSuggestions.applyAll(LOCAL_OWNER_ID, storyId);
    else await data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(4));
    const s = await data.castSuggestions.state(LOCAL_OWNER_ID, storyId);
    const snap = s.history.find((h) => h.characterId === mara)!;
    expect(snap.changedSince).toBe(true);
    // right after the restore her texts equal the snapshot: restoring it again loses nothing
    await data.castSuggestions.restore(LOCAL_OWNER_ID, snap.id);
    expect(characters.get(db, mara)!.voice).toBe('Low. Even.');
    expect((await data.castSuggestions.state(LOCAL_OWNER_ID, storyId)).history.find((h) => h.id === snap.id)!.changedSince).toBe(false);
  }
});

test('restore for a member who left the cast writes the sheet back but no layer', async () => {
  const { db, data, storyId, mara, idOf } = await withSuggestions();
  await data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(2));
  const snap = (await data.castSuggestions.state(LOCAL_OWNER_ID, storyId)).history[0]!.id;
  cast.remove(db, storyId, mara);
  await data.castSuggestions.restore(LOCAL_OWNER_ID, snap);
  expect(characters.get(db, mara).looks).toBe('Tall.');
  expect(db.query('SELECT COUNT(*) AS n FROM story_characters WHERE story_id = ? AND character_id = ?').get(storyId, mara)).toEqual({ n: 0 });
});

test('history keeps the newest ten of the story', async () => {
  const { db, data, storyId, mara, idOf } = await withSuggestions();
  await data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(1));
  const first = (await data.castSuggestions.state(LOCAL_OWNER_ID, storyId)).history[0]!.id;
  for (let i = 0; i < 11; i++) await data.castSuggestions.restore(LOCAL_OWNER_ID, first);
  const h = (await data.castSuggestions.state(LOCAL_OWNER_ID, storyId)).history;
  expect(h).toHaveLength(10);
  expect(h.every((x) => x.reason === 'restore' && x.characterId === mara)).toBe(true);
  expect(h.map((x) => x.id)).toEqual([...h.map((x) => x.id)].sort((a, b) => b - a));
  expect(db.query('SELECT COUNT(*) AS n FROM cast_snapshots').get()).toEqual({ n: 12 });
});

test('stop ends the live cast run; nothing is stored', async () => {
  const env = setup({ replies: [slow] });
  const run = await env.data.castSuggestions.suggest(LOCAL_OWNER_ID, env.storyId, false);
  expect(await refusal(env.data.castSuggestions.stop(OTHER, env.storyId))).toEqual({ status: 404, message: 'Story not found' });
  await env.data.castSuggestions.stop(LOCAL_OWNER_ID, env.storyId);
  expect(await ended(env.db, run.generationId)).toBe('aborted');
  const s = await env.data.castSuggestions.state(LOCAL_OWNER_ID, env.storyId);
  expect(s.run).toMatchObject({ id: run.runId, outcome: null, generation: { status: 'aborted' } });
  await env.data.castSuggestions.stop(LOCAL_OWNER_ID, env.storyId); // nothing live: a no-op
});

test('every method refuses a foreign owner with a 404 and changes nothing', async () => {
  const { data, storyId, idOf, mara, db } = await withSuggestions();
  await data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(1));
  const snapId = (await data.castSuggestions.state(LOCAL_OWNER_ID, storyId)).history[0]!.id;
  const before = JSON.stringify(await data.castSuggestions.state(LOCAL_OWNER_ID, storyId));
  const sheet = characters.get(db, mara);
  expect(await refusal(data.castSuggestions.state(OTHER, storyId))).toEqual({ status: 404, message: 'Story not found' });
  expect(await refusal(data.castSuggestions.suggest(OTHER, storyId, true))).toEqual({ status: 404, message: 'Story not found' });
  expect(await refusal(data.castSuggestions.distill(OTHER, storyId, true))).toEqual({ status: 404, message: 'Story not found' });
  expect(await refusal(data.castSuggestions.apply(OTHER, idOf(2)))).toEqual({ status: 404, message: 'Suggestion not found' });
  expect(await refusal(data.castSuggestions.skip(OTHER, idOf(2)))).toEqual({ status: 404, message: 'Suggestion not found' });
  expect(await refusal(data.castSuggestions.applyAll(OTHER, storyId))).toEqual({ status: 404, message: 'Story not found' });
  expect(await refusal(data.castSuggestions.restore(OTHER, snapId))).toEqual({ status: 404, message: 'Snapshot not found' });
  expect(JSON.stringify(await data.castSuggestions.state(LOCAL_OWNER_ID, storyId))).toBe(before);
  expect(characters.get(db, mara)).toEqual(sheet);
});

test('a character owned by someone else is refused even in the owner\'s story', async () => {
  const { db, data, mara, idOf } = await withSuggestions();
  db.query('UPDATE characters SET owner_id = ? WHERE id = ?').run(OTHER, mara);
  expect(await refusal(data.castSuggestions.apply(LOCAL_OWNER_ID, idOf(2)))).toEqual({ status: 404, message: 'Suggestion not found' });
});

const TOM = { name: 'Tom Reed', personality: 'Dry.', looks: 'Tall.', voice: '', story: 'Owes Mara money.', reason: 'He runs the ferry.', chapter: 1 };

/** A story whose newest cast run proposes the given people (and Mara's first SET change), and its state. */
async function withPeople(people: object[], before?: (env: ReturnType<typeof setup>) => void) {
  const env = setup({ replies: [streamed(JSON.stringify({ suggestions: [{ reason: 'Because.', chapter: 2, ...SET[0] }], people }))] });
  before?.(env);
  const run = await env.data.castSuggestions.suggest(LOCAL_OWNER_ID, env.storyId, false);
  await ended(env.db, run.generationId);
  return { ...env, state: await env.data.castSuggestions.state(LOCAL_OWNER_ID, env.storyId) };
}

test('state lists the proposed people; a name the library has is marked as that character', async () => {
  let ada = 0;
  const { state } = await withPeople([TOM, { ...TOM, name: 'ADA' }], (env) => {
    ada = characters.create(env.db, LOCAL_OWNER_ID, { name: 'Ada', looks: 'Small.' });
  });
  expect(state.run).toMatchObject({ outcome: 'ok', found: 3 });
  expect(state.counts).toEqual({ pending: 1, applied: 0, skipped: 0 });
  expect(state.people).toEqual([
    { id: expect.any(Number), name: 'Tom Reed', personality: 'Dry.', looks: 'Tall.', voice: '', story: 'Owes Mara money.', reason: 'He runs the ferry.', chapter: 1, state: 'pending', existing: null, characterId: null },
    { id: expect.any(Number), name: 'ADA', personality: 'Dry.', looks: 'Tall.', voice: '', story: 'Owes Mara money.', reason: 'He runs the ferry.', chapter: 1, state: 'pending', existing: { id: ada, name: 'Ada', inCast: false }, characterId: null },
  ]);
});

test('addPerson creates a library character with the drafted sheet and adds them to the cast with the drafted In this story', async () => {
  const { db, data, storyId, state } = await withPeople([TOM]);
  const { characterId } = await data.castSuggestions.addPerson(LOCAL_OWNER_ID, state.people[0]!.id);
  expect(characters.get(db, characterId)).toMatchObject({ owner_id: LOCAL_OWNER_ID, name: 'Tom Reed', personality: 'Dry.', looks: 'Tall.', voice: '' });
  expect(cast.list(db, storyId).map((m) => [m.name, m.layer])).toEqual([
    ['Mara', 'Keeps the light.'],
    ['Ivo Brand', ''],
    ['Tom Reed', 'Owes Mara money.'],
  ]);
  const after = await data.castSuggestions.state(LOCAL_OWNER_ID, storyId);
  expect(after.people[0]).toMatchObject({ state: 'added', characterId, existing: { id: characterId, name: 'Tom Reed', inCast: true } });
  // decided once; Apply all never touched it and leaves people alone
  expect(await refusal(data.castSuggestions.addPerson(LOCAL_OWNER_ID, state.people[0]!.id))).toEqual({ status: 409, message: 'Tom Reed was already added.' });
  expect(await refusal(data.castSuggestions.skipPerson(LOCAL_OWNER_ID, state.people[0]!.id))).toEqual({ status: 409, message: 'Tom Reed was already added.' });
});

test('addPerson adds the library character of that name and leaves the sheet alone; In this story is filled only while blank', async () => {
  let ada = 0;
  const { db, data, storyId, otherStory, state } = await withPeople([{ ...TOM, name: 'ada' }], (env) => {
    ada = characters.create(env.db, LOCAL_OWNER_ID, { name: 'Ada', personality: 'Kind.', looks: 'Small.', voice: 'Soft.' });
    cast.add(env.db, env.otherStory, ada);
    cast.setLayer(env.db, env.otherStory, ada, 'Mends nets.');
  });
  expect(await data.castSuggestions.addPerson(LOCAL_OWNER_ID, state.people[0]!.id)).toEqual({ characterId: ada });
  expect(characters.get(db, ada)).toMatchObject({ name: 'Ada', personality: 'Kind.', looks: 'Small.', voice: 'Soft.' });
  expect(texts(db, storyId, ada).layer).toBe('Owes Mara money.');
  expect(texts(db, otherStory, ada).layer).toBe('Mends nets.');
  expect(characters.list(db, LOCAL_OWNER_ID).filter((c) => c.name.toLowerCase() === 'ada')).toHaveLength(1);

  // already in the cast with her own text: the Add only marks the card
  let ivoLike = 0;
  const second = await withPeople([{ ...TOM, name: 'Bea' }], (env) => {
    ivoLike = characters.create(env.db, LOCAL_OWNER_ID, { name: 'Bea' });
  });
  cast.add(second.db, second.storyId, ivoLike);
  cast.setLayer(second.db, second.storyId, ivoLike, 'Her own words.');
  await second.data.castSuggestions.addPerson(LOCAL_OWNER_ID, second.state.people[0]!.id);
  expect(texts(second.db, second.storyId, ivoLike).layer).toBe('Her own words.');
});

test('skipPerson, Apply all and the refusals: another owner, decided twice, a newer run', async () => {
  const { db, data, storyId, state } = await withPeople([TOM, { ...TOM, name: 'Ada' }]);
  const [tom, ada] = state.people.map((p) => p.id) as [number, number];
  expect(await refusal(data.castSuggestions.addPerson(OTHER, tom))).toEqual({ status: 404, message: 'Suggestion not found' });
  expect(await refusal(data.castSuggestions.skipPerson(OTHER, tom))).toEqual({ status: 404, message: 'Suggestion not found' });
  expect(await refusal(data.castSuggestions.addPerson(LOCAL_OWNER_ID, 99999))).toEqual({ status: 409, message: 'This suggestion is gone; reload the page' });

  expect(await data.castSuggestions.applyAll(LOCAL_OWNER_ID, storyId)).toEqual({ applied: 1, left: 0 });
  expect((await data.castSuggestions.state(LOCAL_OWNER_ID, storyId)).people.map((p) => p.state)).toEqual(['pending', 'pending']);
  expect(cast.list(db, storyId)).toHaveLength(2);

  await data.castSuggestions.skipPerson(LOCAL_OWNER_ID, tom);
  expect(await refusal(data.castSuggestions.skipPerson(LOCAL_OWNER_ID, tom))).toEqual({ status: 409, message: 'This suggestion was skipped.' });
  expect(await refusal(data.castSuggestions.addPerson(LOCAL_OWNER_ID, tom))).toEqual({ status: 409, message: 'This suggestion was skipped.' });

  const newer = await data.castSuggestions.suggest(LOCAL_OWNER_ID, storyId, true);
  await ended(db, newer.generationId);
  expect(await refusal(data.castSuggestions.addPerson(LOCAL_OWNER_ID, ada))).toEqual({ status: 409, message: 'This suggestion was skipped.' });
  expect(characters.list(db, LOCAL_OWNER_ID).map((c) => c.name).sort()).toEqual(['Ivo Brand', 'Mara']);
});
