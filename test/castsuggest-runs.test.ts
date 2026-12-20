import { afterEach, beforeEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import type { TrialConfig } from '../src/lib/server/config';
import { connections } from '../src/lib/server/connections/repo';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { CAST_BUSY_TEXT, NOTES_BUSY_TEXT, PLAN_BUSY_TEXT, UserError } from '../src/lib/server/errors';
import { openAccounts } from '../src/lib/server/hosted/accounts';
import { trialPolicyFor } from '../src/lib/server/hosted/trial';
import { setTrial } from '../src/lib/server/policy/trial';
import { editorSettings, writerSettings } from '../src/lib/server/models/settings';
import { cast, castInputFor } from '../src/lib/server/cast/repo';
import { characters } from '../src/lib/server/characters/repo';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { CAST_EARLIER_PEOPLE, CAST_EARLIER_PROPOSED, CAST_LATER_CHAPTERS, buildCastMessages } from '../src/lib/server/castsuggest/prompts';
import { finishCastRun, latestRun, pendingPeople, pendingSuggestions } from '../src/lib/server/castsuggest/runs';
import { distill, stop, suggest } from '../src/lib/server/castsuggest/actions';
import { startNotesRun } from '../src/lib/server/notes/runs';
import { startAsk, stopAsk } from '../src/lib/server/plan/runs';
import { abortGeneration, getGeneration, liveRuns, subscribe } from '../src/lib/server/workbench/generations';
import { testDb } from './helpers/db';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';

setDefaultTimeout(20_000);

const ENV: Record<string, string | undefined> = {};
const stops: (() => void)[] = [];
const consoleError = console.error;
beforeEach(() => {
  // a failed run logs the provider's error on purpose; keep the test output clean
  console.error = () => {};
});
afterEach(() => {
  console.error = consoleError;
  while (stops.length) stops.pop()!();
});

const chunk = (content: string) => ({ choices: [{ delta: { content } }] });
const streamed = (text: string, completion = 20): MockReply => ({
  stream: [chunk(text.slice(0, 10)), chunk(text.slice(10)), { choices: [], usage: { prompt_tokens: 100, completion_tokens: completion } }, '[DONE]'],
});
const slow: MockReply = { stream: [chunk('Part'), { delayMs: 5000 }, chunk('.'), '[DONE]'] };

const SUGGESTIONS = {
  suggestions: [
    { character: 'Mara', field: 'looks', op: 'add', new: 'A scar on her left hand.', reason: 'The rope burnt her.', chapter: 2 },
    { character: '  mara  ', field: 'story', op: 'replace', old: 'keeps the light', new: 'keeps the light alone', reason: 'The keeper left.', chapter: 2 },
    { character: 'IVO   BRAND', field: 'voice', op: 'remove', old: 'Loud.', reason: 'He whispers now.', chapter: 1 },
    { character: 'The Keeper', field: 'personality', op: 'add', new: 'Gone.', reason: 'Not in the cast.', chapter: 1 },
  ],
};
const SUGGESTIONS_JSON = JSON.stringify(SUGGESTIONS);

/** A story with Mara and Ivo Brand in its cast, two chapters, and a mock editor answering with the queued replies in turn. */
function setup(opts: { replies?: MockReply[] } = {}) {
  const queue = [...(opts.replies ?? [])];
  const m = startMockOpenAI({ chat: () => queue.shift() ?? streamed('{"suggestions":[]}') });
  stops.push(m.stop);
  const db = testDb();
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Lighthouse', newCharacters: ['Mara', 'Ivo Brand'] });
  const [mara, ivo] = cast.list(db, storyId).map((c) => c.characterId) as [number, number];
  characters.update(db, mara, { personality: 'Calm.', looks: 'Tall.', voice: 'Low.' });
  characters.update(db, ivo, { voice: 'Loud. Quick.' });
  cast.setLayer(db, storyId, mara, '{{char}} keeps the light.');
  stories.update(db, LOCAL_OWNER_ID, storyId, { notes: '## People\n- Mara keeps the ledger' });
  chapters.add(db, storyId, 'Chapter one: the keeper has two lamps.', 'generated');
  const two = chapters.add(db, storyId, 'Chapter two: the rope burns.', 'generated');
  const cid = connections.save(db, { name: 'Mock', baseUrl: m.url });
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: cid, model: 'writer-model' });
  editorSettings.update(db, editorSettings.global(db).id, { connection_id: cid, model: 'editor-model', context_length: 2000, max_tokens: 8000 });
  return { db, storyId, mara, ivo, chapterTwo: two.id };
}

/** Three more chapters of about 600 tokens each: with the editor's context of 2000, the story no longer fits one request. */
function makeLong(db: Database, storyId: number): void {
  for (const n of [3, 4, 5]) chapters.add(db, storyId, `Chapter ${n}: ` + 'the sea keeps its own ledger. '.repeat(80), 'generated');
}

/** Resolves once the run has an outcome (every part ended), or fails after 10 s. */
async function closed(db: Database, runId: number): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if ((db.query('SELECT outcome FROM cast_runs WHERE id = ?').get(runId) as { outcome: string | null }).outcome !== null) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('the cast run did not close');
}

/** The user message of every request a run sent, in order. */
function sent(db: Database, runId: number): string[] {
  const rows = db.query("SELECT request_json FROM generations WHERE kind = 'cast' AND target_id = ? ORDER BY id").all(runId) as { request_json: string }[];
  return rows.map((r) => (JSON.parse(r.request_json).messages as { content: string }[]).at(-1)!.content);
}

/** Resolves once the generation has ended (its onEnd has run by then). */
function ended(db: Database, id: number): Promise<string> {
  return new Promise((resolve) => {
    const row = getGeneration(db, id)!;
    if (!['pending', 'streaming'].includes(row.status)) return resolve(row.status);
    subscribe(db, id, { onDelta() {}, onEnd: (s) => resolve(s) });
  });
}

/** Resolves once the generation has sent its first text (or ended). */
function started(db: Database, id: number): Promise<void> {
  return new Promise((resolve) => subscribe(db, id, { onDelta: () => resolve(), onEnd: () => resolve() }));
}

/** The refusal a call throws, as status, message, code, count and link. */
async function refusal(p: () => unknown) {
  const e = await Promise.resolve()
    .then(p)
    .then(
      () => null,
      (err) => err,
    );
  if (!(e instanceof UserError)) throw new Error(`expected a refusal, got ${e}`);
  return { status: e.status, message: e.message, code: e.extra?.code, count: e.extra?.count, link: e.extra?.link };
}

test('suggest reads the newest chapter: the exact request buildCastMessages gives, read_to its number', async () => {
  const { db, storyId, chapterTwo } = setup();
  const run = suggest(db, ENV, LOCAL_OWNER_ID, storyId, false);
  await ended(db, run.generationId);
  const story = stories.byId(db, storyId)!;
  const expected = buildCastMessages({
    editorPrompt: editorSettings.effective(db, storyId).prompt,
    cast: castInputFor(db, storyId),
    userName: story.user_name,
    notes: story.notes,
    mode: 'chapter',
    chapters: [{ number: 2, body: 'Chapter two: the rope burns.' }],
    laterExist: false,
  });
  expect(JSON.parse(getGeneration(db, run.generationId)!.request_json).messages).toEqual(expected);
  expect(getGeneration(db, run.generationId)!.kind).toBe('cast');
  expect(latestRun(db, storyId)).toMatchObject({ id: run.runId, kind: 'chapter', chapter_id: chapterTwo, read_to: 2, outcome: 'ok' });
});

test('distill reads every chapter in order; read_to is the highest number read', async () => {
  const { db, storyId } = setup();
  const run = distill(db, ENV, LOCAL_OWNER_ID, storyId, false);
  await ended(db, run.generationId);
  const user = (JSON.parse(getGeneration(db, run.generationId)!.request_json).messages as { content: string }[]).at(-1)!.content;
  expect(user).toContain('# The story so far\n\n## Chapter 1\nChapter one: the keeper has two lamps.\n\n## Chapter 2\nChapter two: the rope burns.');
  expect(latestRun(db, storyId)).toMatchObject({ kind: 'distill', chapter_id: null, read_to: 2 });
});

test('a story over the editor context is read in parts: each part is told what the earlier ones proposed, and the run closes once after the last', async () => {
  const one = { suggestions: [{ character: 'Mara', field: 'looks', op: 'add', new: 'A scar on her left hand.', reason: 'The rope.', chapter: 2 }] };
  const two = {
    suggestions: [
      { character: 'Mara', field: 'looks', op: 'add', new: 'A scar on her left hand.', reason: 'Said again.', chapter: 4 },
      { character: 'Ivo Brand', field: 'voice', op: 'remove', old: 'Loud.', reason: 'He whispers now.', chapter: 4 },
    ],
  };
  const old = { suggestions: [{ character: 'Mara', field: 'voice', op: 'add', new: 'Hoarse.', reason: 'Smoke.', chapter: 2 }] };
  const { db, storyId, mara, ivo } = setup({ replies: [streamed(JSON.stringify(old)), streamed(JSON.stringify(one)), streamed(JSON.stringify(two))] });
  const earlier = suggest(db, ENV, LOCAL_OWNER_ID, storyId, false);
  await ended(db, earlier.generationId);
  makeLong(db, storyId);

  const run = distill(db, ENV, LOCAL_OWNER_ID, storyId, true);
  expect(latestRun(db, storyId)).toMatchObject({ id: run.runId, read_from: 1, read_to: 3, outcome: null });
  await ended(db, run.generationId);
  // the older set stays on screen until the whole run has closed
  expect(pendingSuggestions(db, storyId).map((s) => s.new_text)).toEqual(['Hoarse.']);
  await closed(db, run.runId);

  const requests = sent(db, run.runId);
  expect(requests).toHaveLength(3);
  expect(requests[0]).toContain('# Chapters 1 to 3 of the story\n\n## Chapter 1\n');
  expect(requests[0]).not.toContain('# Already proposed');
  expect(requests[0]).toContain(CAST_LATER_CHAPTERS);
  expect(requests[1]).toContain('# Chapters 4 to 4 of the story\n\n## Chapter 4\n');
  expect(requests[1]).not.toContain('## Chapter 3\n');
  expect(requests[1]).toContain(`# Already proposed from the earlier chapters\n${CAST_EARLIER_PROPOSED}\n{"character":"Mara","field":"looks","op":"add","old":"","new":"A scar on her left hand."}`);
  expect(requests[2]).toContain('# Chapters 5 to 5 of the story');
  expect(requests[2]).toContain('{"character":"Ivo Brand","field":"voice","op":"remove","old":"Loud.","new":""}');
  expect(requests[2]).not.toContain(CAST_LATER_CHAPTERS);

  expect(latestRun(db, storyId)).toMatchObject({ id: run.runId, kind: 'distill', read_to: 5, outcome: 'ok' });
  // the repeated change is stored once; the third part found nothing
  expect(pendingSuggestions(db, storyId).map((s) => [s.seq, s.character_id, s.field, s.op, s.chapter])).toEqual([
    [1, mara, 'looks', 'add', 2],
    [2, ivo, 'voice', 'remove', 4],
  ]);
  expect((db.query('SELECT state FROM cast_suggestions WHERE run_id = ?').all(earlier.runId) as { state: string }[]).map((s) => s.state)).toEqual(['skipped']);
  expect(liveRuns(db, LOCAL_OWNER_ID)).toEqual([]);
});

test('a later part that fails or is stopped closes the run with what the earlier parts found', async () => {
  const one = { suggestions: [{ character: 'Mara', field: 'looks', op: 'add', new: 'A scar on her left hand.', reason: 'The rope.', chapter: 2 }] };
  for (const second of [{ status: 500, json: { error: { message: 'boom' } } } as MockReply, streamed('not json at all'), slow]) {
    const { db, storyId } = setup({ replies: [streamed(JSON.stringify(one)), second] });
    makeLong(db, storyId);
    const run = distill(db, ENV, LOCAL_OWNER_ID, storyId, false);
    await ended(db, run.generationId);
    if (second === slow) {
      // the second part is live: Stop keeps the first part's suggestions
      for (let i = 0; i < 200 && liveRuns(db, LOCAL_OWNER_ID).length === 0; i++) await new Promise((r) => setTimeout(r, 10));
      stop(db, LOCAL_OWNER_ID, storyId);
    }
    await closed(db, run.runId);
    expect(sent(db, run.runId)).toHaveLength(2);
    expect(latestRun(db, storyId)).toMatchObject({ outcome: 'ok', read_to: 3 });
    expect(pendingSuggestions(db, storyId).map((s) => s.new_text)).toEqual(['A scar on her left hand.']);
  }
});

test('a first part that fails leaves nothing, like a run in one request', async () => {
  const { db, storyId } = setup({ replies: [{ status: 500, json: { error: { message: 'boom' } } }] });
  makeLong(db, storyId);
  const run = distill(db, ENV, LOCAL_OWNER_ID, storyId, false);
  await ended(db, run.generationId);
  expect(sent(db, run.runId)).toHaveLength(1);
  expect(latestRun(db, storyId)).toMatchObject({ outcome: null, read_from: 1, read_to: 3 });
  expect(pendingSuggestions(db, storyId)).toEqual([]);
});

test('a readable reply stores suggestions per cast member by name (case and spaces folded), drops strangers, and skips the older set', async () => {
  const later = { suggestions: [{ character: 'Mara', field: 'voice', op: 'add', new: 'Hoarse.', reason: 'Smoke.', chapter: 2 }] };
  const { db, storyId, mara, ivo } = setup({ replies: [streamed(SUGGESTIONS_JSON), streamed(JSON.stringify(later))] });
  const first = suggest(db, ENV, LOCAL_OWNER_ID, storyId, false);
  await ended(db, first.generationId);
  expect(pendingSuggestions(db, storyId).map((s) => [s.seq, s.character_id, s.field, s.op, s.old_text, s.new_text, s.reason, s.chapter])).toEqual([
    [1, mara, 'looks', 'add', '', 'A scar on her left hand.', 'The rope burnt her.', 2],
    [2, mara, 'story', 'replace', 'keeps the light', 'keeps the light alone', 'The keeper left.', 2],
    [3, ivo, 'voice', 'remove', 'Loud.', '', 'He whispers now.', 1],
  ]);
  const second = distill(db, ENV, LOCAL_OWNER_ID, storyId, true);
  await ended(db, second.generationId);
  expect(pendingSuggestions(db, storyId).map((s) => s.new_text)).toEqual(['Hoarse.']);
  const states = db.query('SELECT state FROM cast_suggestions WHERE run_id = ? ORDER BY seq').all(first.runId) as { state: string }[];
  expect(states.map((s) => s.state)).toEqual(['skipped', 'skipped', 'skipped']);
});

test('a name two cast members share once case and spaces are folded names nobody: its suggestions are dropped', async () => {
  const { db, storyId, ivo } = setup({ replies: [streamed(SUGGESTIONS_JSON)] });
  const twin = characters.create(db, LOCAL_OWNER_ID, { name: ' MARA ' });
  cast.add(db, storyId, twin);
  const run = suggest(db, ENV, LOCAL_OWNER_ID, storyId, false);
  await ended(db, run.generationId);
  expect(latestRun(db, storyId)!.outcome).toBe('ok');
  expect(pendingSuggestions(db, storyId).map((s) => [s.seq, s.character_id, s.field])).toEqual([[1, ivo, 'voice']]);
});

test('an unreadable, a cut, an aborted and a failed run leave the older pending suggestions pending', async () => {
  const { db, storyId } = setup({
    replies: [streamed(SUGGESTIONS_JSON), streamed('I could not do that.'), streamed('half a repl', 8000), slow, { status: 500, json: { error: { message: 'boom' } } }],
  });
  const first = suggest(db, ENV, LOCAL_OWNER_ID, storyId, false);
  await ended(db, first.generationId);
  expect(pendingSuggestions(db, storyId)).toHaveLength(3);

  const unreadable = suggest(db, ENV, LOCAL_OWNER_ID, storyId, true);
  await ended(db, unreadable.generationId);
  expect(latestRun(db, storyId)!.outcome).toBe('unreadable');
  expect(pendingSuggestions(db, storyId)).toHaveLength(3);

  const cut = suggest(db, ENV, LOCAL_OWNER_ID, storyId, true);
  await ended(db, cut.generationId);
  expect(latestRun(db, storyId)!.outcome).toBe('cut');
  expect(pendingSuggestions(db, storyId)).toHaveLength(3);

  const aborted = suggest(db, ENV, LOCAL_OWNER_ID, storyId, true);
  await started(db, aborted.generationId);
  abortGeneration(db, aborted.generationId);
  await ended(db, aborted.generationId);
  expect(latestRun(db, storyId)!.outcome).toBeNull();
  expect(pendingSuggestions(db, storyId)).toHaveLength(3);

  const failed = suggest(db, ENV, LOCAL_OWNER_ID, storyId, true);
  await ended(db, failed.generationId);
  expect(latestRun(db, storyId)!.outcome).toBeNull();
  expect(pendingSuggestions(db, storyId)).toHaveLength(3);
});

test('finishCastRun ignores a run that ended error or aborted', async () => {
  const { db, storyId } = setup({ replies: [streamed(SUGGESTIONS_JSON)] });
  const run = suggest(db, ENV, LOCAL_OWNER_ID, storyId, false);
  await ended(db, run.generationId);
  finishCastRun(db, run.runId, 'error');
  finishCastRun(db, run.runId, 'aborted');
  expect(latestRun(db, storyId)!.outcome).toBe('ok');
  expect(pendingSuggestions(db, storyId)).toHaveLength(3);
});

test('the refusals: foreign story, no chapter, editor, context and undecided suggestions', async () => {
  const { db, storyId } = setup({ replies: [streamed(SUGGESTIONS_JSON)] });
  expect(await refusal(() => suggest(db, ENV, LOCAL_OWNER_ID + 1, storyId, false))).toMatchObject({ status: 404, message: 'Story not found' });
  expect(await refusal(() => distill(db, ENV, LOCAL_OWNER_ID + 1, storyId, false))).toMatchObject({ status: 404, message: 'Story not found' });

  const empty = stories.create(db, LOCAL_OWNER_ID, { title: 'Empty', newCharacters: ['Nobody'] });
  for (const start of [suggest, distill]) {
    expect(await refusal(() => start(db, ENV, LOCAL_OWNER_ID, empty, false))).toEqual({ status: 409, message: 'There is no chapter to read yet.', code: undefined, count: undefined, link: undefined });
  }

  editorSettings.update(db, editorSettings.global(db).id, { model: null });
  expect(await refusal(() => suggest(db, ENV, LOCAL_OWNER_ID, storyId, false))).toMatchObject({ status: 400, message: 'Set a connection and model for the editor first' });
  editorSettings.update(db, editorSettings.global(db).id, { model: 'editor-model', context_length: 5 });
  expect((await refusal(() => distill(db, ENV, LOCAL_OWNER_ID, storyId, false))).message).toMatch(/^This needs about [\d,]+ tokens, but the editor model takes 5\./);
  editorSettings.update(db, editorSettings.global(db).id, { context_length: 2000 });

  const first = suggest(db, ENV, LOCAL_OWNER_ID, storyId, false);
  await ended(db, first.generationId);
  expect(await refusal(() => distill(db, ENV, LOCAL_OWNER_ID, storyId, false))).toEqual({
    status: 409,
    message: 'There are 3 suggestions you have not decided on.',
    code: 'pending',
    count: 3,
    link: undefined,
  });
  expect(db.query('SELECT COUNT(*) AS n FROM cast_runs').get()).toEqual({ n: 1 });
});

test('not on the free trial: a hosted account without a connection gets the needs-key refusal', async () => {
  const db = testDb();
  const config: TrialConfig = {
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: 'sk-trial',
    model: 'tiny',
    editorModel: 'tiny-editor',
    reasoningEffort: 'off',
    brainstormTokens: 1500,
    chapterTokens: 2500,
    checkTokens: 2000,
    inputTokens: 8000,
    dailyTokens: 2_000_000,
  };
  setTrial(db, trialPolicyFor(openAccounts(':memory:'), config, 'ann@example.org'));
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'Fog', newCharacters: ['Mara'] });
  chapters.add(db, storyId, 'Fog.', 'generated');
  expect(await refusal(() => suggest(db, ENV, LOCAL_OWNER_ID, storyId, false))).toMatchObject({
    status: 400,
    message: 'This needs your own key. Add a connection to use it.',
  });
  expect(db.query('SELECT COUNT(*) AS n FROM cast_runs').get()).toEqual({ n: 0 });
});

test('one live story-scoped run: a cast run, a notes run and a plan ask refuse each other with the live run\'s sentence and page', async () => {
  const { db, storyId } = setup({ replies: [slow, slow, slow] });
  const castLink = { href: `/stories/${storyId}/cast`, label: 'open the cast' };
  const notes = () => startNotesRun(db, ENV, storyId, { mode: 'distill' }, false);
  const ask = () => startAsk(db, ENV, storyId, { kind: 'next', count: 2, lean: '' });
  const castRun = () => distill(db, ENV, LOCAL_OWNER_ID, storyId, false);

  const live = castRun();
  expect(CAST_BUSY_TEXT).toBe('The editor is still reading for the cast. Wait for it or press Stop.');
  expect(await refusal(castRun)).toMatchObject({ status: 409, message: CAST_BUSY_TEXT, link: castLink });
  expect(await refusal(notes)).toMatchObject({ status: 409, message: CAST_BUSY_TEXT, link: castLink });
  expect(await refusal(ask)).toMatchObject({ status: 409, message: CAST_BUSY_TEXT, link: castLink });
  expect(liveRuns(db, LOCAL_OWNER_ID)).toEqual([{ id: live.generationId, kind: 'cast', href: `/stories/${storyId}/cast` }]);
  abortGeneration(db, live.generationId);
  await ended(db, live.generationId);

  const liveNotes = notes();
  expect(await refusal(castRun)).toMatchObject({ status: 409, message: NOTES_BUSY_TEXT, link: { href: `/stories/${storyId}/notes`, label: 'open the notes' } });
  abortGeneration(db, liveNotes.generationId);
  await ended(db, liveNotes.generationId);

  const liveAsk = ask();
  expect(await refusal(castRun)).toMatchObject({ status: 409, message: PLAN_BUSY_TEXT, link: { href: `/stories/${storyId}/plan`, label: 'open the plan' } });
  stopAsk(db, storyId);
  await ended(db, liveAsk.generationId);
});

const TOM = { name: 'Tom Reed', personality: 'Dry.', looks: 'Tall.', voice: '', story: 'Owes Mara money.', reason: 'He runs the ferry.', chapter: 1 };

test('a reply stores the people who are not in the cast; a cast member and a repeated name are dropped, and no library name is sent', async () => {
  const reply = { suggestions: SUGGESTIONS.suggestions, people: [TOM, { ...TOM, name: ' mara ' }, { ...TOM, name: 'Ada', looks: '' }] };
  const { db, storyId } = setup({ replies: [streamed(JSON.stringify(reply))] });
  characters.create(db, LOCAL_OWNER_ID, { name: 'Ada' });
  characters.create(db, LOCAL_OWNER_ID + 1, { name: 'Someone Else' });
  const run = suggest(db, ENV, LOCAL_OWNER_ID, storyId, false);
  await ended(db, run.generationId);
  // the request never carries the library: only people the chapters show are proposed
  expect(sent(db, run.runId)[0]).not.toContain('Ada');
  expect(sent(db, run.runId)[0]).not.toContain('Someone Else');
  expect(pendingPeople(db, storyId).map((p) => [p.seq, p.name, p.personality, p.looks, p.voice, p.story, p.reason, p.chapter, p.character_id])).toEqual([
    [1, 'Tom Reed', 'Dry.', 'Tall.', '', 'Owes Mara money.', 'He runs the ferry.', 1, null],
    [2, 'Ada', 'Dry.', '', '', 'Owes Mara money.', 'He runs the ferry.', 1, null],
  ]);
  expect(pendingSuggestions(db, storyId)).toHaveLength(3);
});

test('a story without a cast can be read: the run finds its people, and a reply with only a people list is readable', async () => {
  const { db } = setup({ replies: [streamed(JSON.stringify({ people: [TOM] }))] });
  const castless = stories.create(db, LOCAL_OWNER_ID, { title: 'Castless' });
  chapters.add(db, castless, 'Tom Reed tied up the ferry.', 'imported');
  const run = distill(db, ENV, LOCAL_OWNER_ID, castless, false);
  await ended(db, run.generationId);
  expect(latestRun(db, castless)).toMatchObject({ outcome: 'ok', read_to: 1 });
  expect(pendingPeople(db, castless).map((p) => p.name)).toEqual(['Tom Reed']);
  expect(JSON.parse(getGeneration(db, run.generationId)!.request_json).messages[0].content).not.toContain('## Cast');
});

test('undecided people count as undecided suggestions, and a newer run skips the older people', async () => {
  const { db, storyId } = setup({ replies: [streamed(JSON.stringify({ suggestions: [SUGGESTIONS.suggestions[0]], people: [TOM] })), streamed('{"suggestions":[],"people":[]}')] });
  const first = suggest(db, ENV, LOCAL_OWNER_ID, storyId, false);
  await ended(db, first.generationId);
  expect(await refusal(() => suggest(db, ENV, LOCAL_OWNER_ID, storyId, false))).toMatchObject({ status: 409, message: 'There are 2 suggestions you have not decided on.', code: 'pending', count: 2 });
  const second = suggest(db, ENV, LOCAL_OWNER_ID, storyId, true);
  await ended(db, second.generationId);
  expect(pendingPeople(db, storyId)).toEqual([]);
  expect(db.query('SELECT state FROM cast_people WHERE run_id = ?').all(first.runId)).toEqual([{ state: 'skipped' }]);
});

test('a story read in parts: a later part is told the people already proposed and cannot propose them again', async () => {
  const one = { suggestions: [], people: [TOM] };
  const two = { suggestions: [], people: [{ ...TOM, name: 'tom reed', looks: 'Short.' }, { ...TOM, name: 'Ada' }] };
  const { db, storyId } = setup({ replies: [streamed(JSON.stringify(one)), streamed(JSON.stringify(two))] });
  makeLong(db, storyId);
  const run = distill(db, ENV, LOCAL_OWNER_ID, storyId, false);
  await closed(db, run.runId);
  const requests = sent(db, run.runId);
  expect(requests[0]).not.toContain(CAST_EARLIER_PEOPLE);
  expect(requests[1]).toContain(`${CAST_EARLIER_PEOPLE}\n- Tom Reed\n\n`);
  expect(pendingPeople(db, storyId).map((p) => [p.seq, p.name, p.looks])).toEqual([
    [1, 'Tom Reed', 'Tall.'],
    [2, 'Ada', 'Tall.'],
  ]);
});
