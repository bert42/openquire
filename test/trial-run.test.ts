import { afterEach, beforeEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import type { TrialConfig } from '../src/lib/server/config';
import { connections, resolveConn } from '../src/lib/server/connections/repo';
import { UserError } from '../src/lib/server/errors';
import { openAccounts } from '../src/lib/server/hosted/accounts';
import { trialFingerprint, trialPolicyFor, trialState, trialToday } from '../src/lib/server/hosted/trial';
import type { ChatParams, Conn } from '../src/lib/server/llm/client';
import { NotConfiguredError, editorSettings, resolveGlobalModel, resolveModel, writerSettings, type Purpose } from '../src/lib/server/models/settings';
import { resolvePictureModel } from '../src/lib/server/pictures/settings';
import { setLimits } from '../src/lib/server/policy/limits';
import { TRIAL_LENGTH_LINE, TRIAL_WRAPPING, setTrial, trialEstimate, wrapTrial } from '../src/lib/server/policy/trial';
import { cast } from '../src/lib/server/cast/repo';
import { characters } from '../src/lib/server/characters/repo';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { ask, generate } from '../src/lib/server/workbench/actions';
import { estimateTokens } from '../src/lib/server/workbench/context';
import { drafts } from '../src/lib/server/workbench/drafts';
import { findings, latestCheck, startCheck } from '../src/lib/server/review/checks';
import { abortGeneration, getGeneration, startGeneration, subscribe } from '../src/lib/server/workbench/generations';
import { contextFor, rewriteContextFor, threads } from '../src/lib/server/workbench/threads';
import { testDb } from './helpers/db';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';

setDefaultTimeout(20_000);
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

const EMAIL = 'ann@example.org';
const KEY = 'sk-trial-secret';
const NEEDS_KEY = 'This needs your own key. Add a connection to use it.';
const LINK = { href: '/settings/connections', label: 'add a connection' };
const PURPOSES: Purpose[] = ['brainstorm', 'chapter', 'other'];

const chunk = (delta: object, finish?: string) => ({ choices: [{ delta, ...(finish ? { finish_reason: finish } : {}) }] });
/** What the stand-in answers: text with usage, a 500, reasoning only, or text and then nothing more for a long time. */
type Mode = 'text' | 'fail' | 'leak' | 'reasoning' | 'hang' | 'findings' | 'cut';
const REPLIES: Record<Mode, MockReply> = {
  text: { stream: [chunk({ content: 'An idea.' }, 'stop'), { choices: [], usage: { prompt_tokens: 120, completion_tokens: 30 } }, '[DONE]'] },
  fail: { status: 500, json: { error: { message: 'boom' } } },
  leak: { status: 500, json: { error: { message: 'gateway gw-7 model m-x key sk-secret-detail' } } },
  reasoning: { stream: [chunk({ reasoning: 'thinking' }), chunk({}, 'stop'), '[DONE]'] },
  hang: { stream: [chunk({ content: 'Some text' }), { delayMs: 15_000 }, '[DONE]'] },
  findings: {
    stream: [
      chunk({ content: JSON.stringify({ findings: [{ paragraph: 1, quote: 'two lamps', category: 'count', title: 'One lamp', explanation: 'Chapter one says one.', patch: 'one lamp' }] }) }, 'stop'),
      { choices: [], usage: { prompt_tokens: 300, completion_tokens: 60 } },
      '[DONE]',
    ],
  },
  cut: { stream: [chunk({ content: '{"findings": [{"paragraph": 1, "quo' }, 'length'), { choices: [], usage: { prompt_tokens: 300, completion_tokens: 2000 } }, '[DONE]'] },
};

/** Starts the stand-in provider; its mode can change between calls. */
function standIn() {
  const s = { mode: 'text' as Mode };
  const m = startMockOpenAI({ chat: () => REPLIES[s.mode] });
  stops.push(m.stop);
  return Object.assign(s, { url: m.url, requests: m.requests, chats: () => m.requests.filter((r) => r.path === '/v1/chat/completions') });
}

/** The trial config pointing at a base URL. */
function config(baseUrl: string, inputTokens = 8000): TrialConfig {
  return { baseUrl, apiKey: KEY, model: 'tiny', editorModel: 'tiny-editor', reasoningEffort: 'off', brainstormTokens: 1500, chapterTokens: 2500, checkTokens: 2000, inputTokens, dailyTokens: 2_000_000 };
}

/** A user database with a story, and (unless local) the trial policy of Ann attached. */
function setup(opts: { baseUrl?: string; local?: boolean; inputTokens?: number } = {}) {
  const db = testDb();
  const adb = openAccounts(':memory:');
  if (!opts.local) setTrial(db, trialPolicyFor(adb, config(opts.baseUrl ?? 'http://127.0.0.1:9/v1', opts.inputTokens), EMAIL));
  const storyId = stories.create(db, 1, { title: 'T', newCharacters: ['Mara'] });
  const threadId = threads.active(db, storyId).id;
  return { db, adb, storyId, threadId };
}

/** Another story (with someone in its cast, so the trial has something to work with) and its thread in the same database. */
function another(db: Database) {
  const storyId = stories.create(db, 1, { title: 'U', newCharacters: ['Ewan'] });
  return { storyId, threadId: threads.active(db, storyId).id };
}

/** The refusal a call throws. */
function refusal(fn: () => unknown): Error {
  try {
    fn();
  } catch (e) {
    return e as Error;
  }
  throw new Error('expected a refusal');
}

/** Resolves once the generation has ended (and the trial has been settled). */
function ended(db: Database, id: number): Promise<string> {
  return new Promise((resolve) => {
    const row = getGeneration(db, id);
    if (row && !['pending', 'streaming'].includes(row.status)) return resolve(row.status);
    subscribe(db, id, { onDelta() {}, onEnd: (status) => resolve(status) });
  });
}

/** Resolves once the generation has streamed its first text (so its request reached the stand-in). */
function firstText(db: Database, id: number): Promise<void> {
  return new Promise((resolve) => subscribe(db, id, { onDelta: (d) => d.content && resolve(), onEnd() {} }));
}

const count = (db: Database, table: string) => (db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const attempts = (adb: Database, kind: string) =>
  ((adb.query('SELECT attempts FROM trial_use WHERE trial_key = ? AND kind = ?').get(trialFingerprint(EMAIL), kind) as { attempts: number } | null)?.attempts) ?? 0;
const state = (adb: Database) => trialState(adb, trialFingerprint(EMAIL));

/** Saves a connection and points the writer at it with a model. */
function ownWriter(db: Database, baseUrl: string) {
  const id = connections.save(db, { name: 'Mine', baseUrl, apiKey: 'sk-own' });
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: id, model: 'own-model' });
  return id;
}

test('a Conn built from a connections row never carries trusted', () => {
  const db = testDb();
  const id = connections.save(db, { name: 'Mine', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-own' });
  const conn = resolveConn(connections.get(db, id)!, {}, db);
  expect('trusted' in conn).toBe(false);
});

test('local: without a connection resolveModel throws NotConfiguredError as before, for every purpose', () => {
  const { db, storyId } = setup({ local: true });
  for (const purpose of PURPOSES) {
    const e = refusal(() => resolveModel('writer', db, storyId, {}, purpose));
    expect(e).toBeInstanceOf(NotConfiguredError);
    expect(e.message).toBe('Set a connection and model for the writer first');
  }
});

test('contextFor on the trial: the trial connection, model and cap, the wrapping, and the writer temperature', () => {
  const { db, adb, storyId } = setup();
  const b = contextFor(db, storyId, { kind: 'brainstorm', question: 'What next?' }, {});
  expect(b.conn.name).toBe('Free trial');
  expect(b.request.params.model).toBe('tiny');
  expect(b.request.params.maxTokens).toBe(1500);
  expect(b.request.params.temperature).toBe(writerSettings.global(db).temperature);
  expect(b.request.params.reasoningEffort).toBe('off');
  expect(b.trial).not.toBeNull();
  expect(b.messages[0]!.role).toBe('system');
  expect(b.messages[0]!.content.startsWith(TRIAL_WRAPPING + '\n\n')).toBe(true);
  expect(b.messages.some((m) => m.content.includes(TRIAL_LENGTH_LINE))).toBe(false);
  const g = contextFor(db, storyId, { kind: 'generate', guide: 'She leaves.', template: 'Write chapter {n}: {guide}' }, {});
  expect(g.request.params.maxTokens).toBe(2500);
  expect(g.request.params.temperature).toBe(writerSettings.global(db).temperature);
  expect(g.messages[0]!.content.startsWith(TRIAL_WRAPPING)).toBe(true);
  const last = g.messages.findLast((m) => m.role === 'user')!;
  expect(last.content.endsWith('\n\n' + TRIAL_LENGTH_LINE)).toBe(true);
  // nothing was counted by assembling a request
  expect(attempts(adb, 'brainstorm')).toBe(0);
  expect(attempts(adb, 'chapter')).toBe(0);
});

test('with no connection row, everything off the trial is refused with the needs-key sentence', () => {
  const { db, storyId, threadId } = setup();
  const cases: (() => unknown)[] = [
    () => contextFor(db, storyId, { kind: 'plan', instruction: 'Plan.', request: 'Two chapters.' }, {}),
    () => rewriteContextFor(db, threads.get(db, threadId)!, 'text', 'shorter', {}),
    () => resolveModel('editor', db, storyId, {}),
    () => resolveGlobalModel('writer', db, {}),
    () => resolvePictureModel(db, {}),
  ];
  for (const fn of cases) {
    const e = refusal(fn) as UserError;
    expect(e).toBeInstanceOf(UserError);
    expect(e.message).toBe(NEEDS_KEY);
    expect(e.status).toBe(400);
    expect(e.extra?.link).toEqual(LINK);
  }
});

test('with a connection row but no writer model, the editor and plan are not configured; the brainstorm still uses the trial', () => {
  const { db, storyId } = setup();
  connections.save(db, { name: 'Mine', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-own' });
  expect(refusal(() => resolveModel('editor', db, storyId, {}))).toBeInstanceOf(NotConfiguredError);
  expect(refusal(() => contextFor(db, storyId, { kind: 'plan', instruction: 'Plan.', request: 'Two.' }, {}))).toBeInstanceOf(NotConfiguredError);
  expect(contextFor(db, storyId, { kind: 'brainstorm', question: 'What next?' }, {}).conn.name).toBe('Free trial');
  // the editor keeps its own error even with a model set and no connection
  editorSettings.update(db, editorSettings.global(db).id, { model: 'm' });
  expect(refusal(() => resolveModel('editor', db, storyId, {}))).toBeInstanceOf(NotConfiguredError);
});

test('a writer with its own connection and model never uses the trial', async () => {
  const s = standIn();
  const { db, adb, storyId, threadId } = setup({ baseUrl: s.url });
  ownWriter(db, s.url);
  const ctx = contextFor(db, storyId, { kind: 'brainstorm', question: 'What next?' }, {});
  expect(ctx.trial).toBeNull();
  expect(ctx.conn.name).toBe('Mine');
  expect(ctx.request.params.model).toBe('own-model');
  const r = ask(db, {}, threadId, 'What next?');
  await ended(db, r.generationId);
  expect(s.chats()[0]!.headers.authorization).toBe('Bearer sk-own');
  expect(state(adb)).toEqual({ brainstorm: 'left', chapter: 'left', check: 'left' });
  expect(attempts(adb, 'brainstorm')).toBe(0);
});

test('ask and generate on the trial end to end: one of each, then the used sentences', async () => {
  const s = standIn();
  const { db, adb, threadId } = setup({ baseUrl: s.url });
  const r = ask(db, {}, threadId, 'What next?');
  expect(await ended(db, r.generationId)).toBe('done');
  expect(threads.message(db, r.answerId)!.content).toBe('An idea.');
  expect(s.chats()).toHaveLength(1);
  expect(s.chats()[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
  expect(s.chats()[0]!.body.model).toBe('tiny');
  expect(state(adb).brainstorm).toBe('used');
  expect(trialToday(adb).tokens).toBe(150);
  const rows = db.query('SELECT request_json FROM generations').all() as { request_json: string }[];
  expect(rows.some((row) => row.request_json.includes(KEY))).toBe(false);

  const messages = count(db, 'messages');
  const e = refusal(() => ask(db, {}, threadId, 'And then?')) as UserError;
  expect(e.message).toBe('That was the free brainstorm answer. Add your own key to ask more.');
  expect(e.status).toBe(409);
  expect(count(db, 'messages')).toBe(messages);

  const g = generate(db, {}, threadId, 'She leaves.');
  expect(await ended(db, g.generationId)).toBe('done');
  expect(state(adb)).toEqual({ brainstorm: 'used', chapter: 'used', check: 'left' });
  expect(s.chats()[1]!.body.max_tokens).toBe(2500);
  const drafts = count(db, 'drafts');
  const e2 = refusal(() => generate(db, {}, threadId, 'Again.')) as UserError;
  expect(e2.message).toBe('That was the free chapter. Add your own key to write more.');
  expect(count(db, 'drafts')).toBe(drafts);
  expect(s.chats()).toHaveLength(2);
  const all = db.query('SELECT request_json FROM generations').all() as { request_json: string }[];
  expect(all.some((row) => row.request_json.includes(KEY))).toBe(false);
});

const EMPTY_STORY = 'Add a character or a premise first, so your free answer has something to work with.';

/** A story with only a title in the same database: no cast, premise, notes or chapters. */
function emptyStory(db: Database) {
  const storyId = stories.create(db, 1, { title: 'The first exile', newCharacters: [] });
  return { storyId, threadId: threads.active(db, storyId).id };
}

test('the trial is not spent on a story with nothing in it: Ask and Generate are refused before any call, no attempt counted', () => {
  const s = standIn();
  const { db, adb } = setup({ baseUrl: s.url });
  const empty = emptyStory(db);
  const messages = count(db, 'messages');
  const drafts = count(db, 'drafts');
  for (const run of [() => ask(db, {}, empty.threadId, 'get ideas based on the title and character'), () => generate(db, {}, empty.threadId, 'The first chapter.')]) {
    const e = refusal(run) as UserError;
    expect(e).toBeInstanceOf(UserError);
    expect(e.message).toBe(EMPTY_STORY);
    expect(e.status).toBe(409);
    expect(e.extra).toEqual({ link: { href: `/stories/${empty.storyId}/cast?add=1`, label: 'add a character' } });
  }
  expect(count(db, 'messages')).toBe(messages);
  expect(count(db, 'drafts')).toBe(drafts);
  expect(count(db, 'generations')).toBe(0);
  expect(attempts(adb, 'brainstorm')).toBe(0);
  expect(attempts(adb, 'chapter')).toBe(0);
  expect(state(adb)).toEqual({ brainstorm: 'left', chapter: 'left', check: 'left' });
  expect(s.chats()).toHaveLength(0);
  // the question stays in the box
  expect(threads.get(db, empty.threadId)!.question).toBe('get ideas based on the title and character');
});

test('a cast member, a premise or notes are enough for the trial to go through', async () => {
  for (const fill of ['cast', 'premise', 'notes'] as const) {
    const s = standIn();
    const { db, adb } = setup({ baseUrl: s.url });
    const empty = emptyStory(db);
    if (fill === 'cast') cast.add(db, empty.storyId, characters.create(db, 1, { name: 'Iria' }));
    else stories.update(db, 1, empty.storyId, { [fill]: 'An exile walks north.' });
    const r = ask(db, {}, empty.threadId, 'What next?');
    expect(await ended(db, r.generationId)).toBe('done');
    expect(attempts(adb, 'brainstorm')).toBe(1);
    expect(s.chats()).toHaveLength(1);
    const system = s.chats()[0]!.body.messages.find((m: { role: string }) => m.role === 'system').content as string;
    expect(system).toContain('Story title: The first exile');
  }
});

test('with the user\'s own key an empty story is never refused', async () => {
  const s = standIn();
  const { db } = setup({ baseUrl: s.url });
  ownWriter(db, s.url);
  const empty = emptyStory(db);
  const r = ask(db, {}, empty.threadId, 'Ideas?');
  expect(await ended(db, r.generationId)).toBe('done');
  expect(s.chats()).toHaveLength(1);
});

test('two stories asking at once: one trial call starts, the other is refused as running', async () => {
  const s = standIn();
  s.mode = 'hang';
  const { db, adb, threadId } = setup({ baseUrl: s.url });
  const other = another(db);
  const r = ask(db, {}, threadId, 'What next?');
  const messages = count(db, 'messages');
  const e = refusal(() => ask(db, {}, other.threadId, 'And here?')) as UserError;
  expect(e.message).toBe('The free trial is already writing for you. Wait for it to finish.');
  expect(count(db, 'messages')).toBe(messages);
  expect(attempts(adb, 'brainstorm')).toBe(1);
  await firstText(db, r.generationId);
  abortGeneration(db, r.generationId);
  await ended(db, r.generationId);
  expect(s.chats()).toHaveLength(1);
});

test('startGeneration refuses a second trial run that slips past resolution, and leaves no row', async () => {
  const s = standIn();
  s.mode = 'hang';
  const { db, adb, storyId, threadId } = setup({ baseUrl: s.url });
  const other = another(db);
  // both requests are resolved while the trial is still left
  const a = contextFor(db, storyId, { kind: 'brainstorm', question: 'Q' }, {});
  const b = contextFor(db, other.storyId, { kind: 'brainstorm', question: 'Q' }, {});
  const target = (tid: number) => ({ kind: 'brainstorm' as const, messageId: threads.addMessage(db, tid, 'assistant', '') });
  const first = startGeneration(db, { scope: { threadId }, target: target(threadId), conn: a.conn, params: a.request.params, trial: a.trial });
  const before = count(db, 'generations');
  const e = refusal(() => startGeneration(db, { scope: { threadId: other.threadId }, target: target(other.threadId), conn: b.conn, params: b.request.params, trial: b.trial })) as UserError;
  expect(e.message).toBe('The free trial is already writing for you. Wait for it to finish.');
  expect(count(db, 'generations')).toBe(before);
  expect(attempts(adb, 'brainstorm')).toBe(1);
  await firstText(db, first);
  abortGeneration(db, first);
  await ended(db, first);
  expect(s.chats()).toHaveLength(1);
});

test('three failures spend the kind; the budget holds what was used, not three reserves', async () => {
  const s = standIn();
  s.mode = 'fail';
  const { db, adb, threadId } = setup({ baseUrl: s.url });
  let estimate = 0;
  for (let i = 0; i < 3; i++) {
    const r = ask(db, {}, threadId, 'What next?');
    expect(await ended(db, r.generationId)).toBe('error');
    estimate = trialEstimate((JSON.parse(getGeneration(db, r.generationId)!.request_json) as ChatParams).messages);
  }
  expect(state(adb).brainstorm).toBe('spent');
  const e = refusal(() => ask(db, {}, threadId, 'What next?')) as UserError;
  expect(e.message).toBe('The free trial did not get an answer in 3 tries. Add your own key to go on.');
  expect(trialToday(adb).tokens).toBe(3 * estimate);
  expect(trialToday(adb).tokens).toBeLessThan(3 * (estimate + 1500));
});

test('wrapTrial: an empty system message becomes the wrapping and a blank line', () => {
  const out = wrapTrial([{ role: 'system', content: '' }, { role: 'user', content: 'Hi' }], 'brainstorm');
  expect(out[0]!.content).toBe(TRIAL_WRAPPING + '\n\n');
});

test('a failed trial run shows a fixed sentence, and the provider text is nowhere in the user database', async () => {
  const s = standIn();
  s.mode = 'leak';
  const { db, threadId } = setup({ baseUrl: s.url });
  const seen: (string | undefined)[] = [];
  {
    const r = ask(db, {}, threadId, 'What next?');
    subscribe(db, r.generationId, { onDelta() {}, onEnd: (_status, error) => seen.push(error) });
    expect(await ended(db, r.generationId)).toBe('error');
    const FIXED = 'The free trial could not answer just now. Try again in a moment.';
    expect(getGeneration(db, r.generationId)!.error).toBe(FIXED);
    expect(seen).toEqual([FIXED]);
    expect(Buffer.from(db.serialize()).includes('sk-secret-detail')).toBe(false);
  }
});

test('a failed run that is not on the trial keeps the provider error text', async () => {
  const s = standIn();
  s.mode = 'leak';
  const { db, threadId } = setup({ baseUrl: s.url, local: true });
  ownWriter(db, s.url);
  const r = ask(db, {}, threadId, 'What next?');
  expect(await ended(db, r.generationId)).toBe('error');
  expect(getGeneration(db, r.generationId)!.error).toContain('sk-secret-detail');
});

test('a reply that is only reasoning is not used but its attempt counts', async () => {
  const s = standIn();
  s.mode = 'reasoning';
  const { db, adb, threadId } = setup({ baseUrl: s.url });
  const r = ask(db, {}, threadId, 'What next?');
  expect(await ended(db, r.generationId)).toBe('done');
  expect(state(adb).brainstorm).toBe('left');
  expect(attempts(adb, 'brainstorm')).toBe(1);
});

test('Stop pressed after text arrived: the kind is used', async () => {
  const s = standIn();
  s.mode = 'hang';
  const { db, adb, threadId } = setup({ baseUrl: s.url });
  const r = ask(db, {}, threadId, 'What next?');
  await firstText(db, r.generationId);
  abortGeneration(db, r.generationId);
  expect(await ended(db, r.generationId)).toBe('aborted');
  expect(state(adb).brainstorm).toBe('used');
});

test('a story too long for the trial is refused before any call, and nothing is counted', () => {
  const s = standIn();
  const { db, adb, storyId, threadId } = setup({ baseUrl: s.url, inputTokens: 1000 });
  chapters.add(db, storyId, 'word '.repeat(2000), 'imported');
  const e = refusal(() => ask(db, {}, threadId, 'What next?')) as UserError;
  expect(e.message).toBe('This story is too long for the free trial. Add your own key to go on.');
  expect(e.status).toBe(413);
  expect(e.extra?.link).toEqual(LINK);
  expect(attempts(adb, 'brainstorm')).toBe(0);
  expect(s.chats()).toHaveLength(0);
});

test('the account limit on runs refuses a trial ask before it is counted', async () => {
  const s = standIn();
  s.mode = 'hang';
  const { db, adb, threadId } = setup({ baseUrl: s.url });
  const other = another(db);
  const conn: Conn = { name: 'Mine', baseUrl: s.url, apiKey: null, timeoutMs: 5000, extraHeaders: {} };
  const messageId = threads.addMessage(db, other.threadId, 'assistant', '');
  const params: ChatParams = { model: 'm', messages: [{ role: 'user', content: 'hi' }], temperature: 0.5, maxTokens: 10, reasoningEffort: 'off' };
  const live = startGeneration(db, { scope: { threadId: other.threadId }, target: { kind: 'brainstorm', messageId }, conn, params });
  setLimits(db, { stories: 10, chapters: 100, characters: 10, gallery: 10, pictureBytes: 1e6, userBytes: 1e9, runs: 1, usedBytes: () => 0 });
  const e = refusal(() => ask(db, {}, threadId, 'What next?')) as UserError;
  expect(e.message).toBe('Two things are already running. Wait for one to finish or stop it.');
  expect(attempts(adb, 'brainstorm')).toBe(0);
  expect(state(adb).brainstorm).toBe('left');
  abortGeneration(db, live);
  await ended(db, live);
});

/** The messages a generation sent, from its stored request body. */
const sent = (db: Database, id: number) => (JSON.parse(getGeneration(db, id)!.request_json) as ChatParams).messages;

test('trialEstimate counts UTF-8 bytes by threes, per message rounded up', () => {
  expect(trialEstimate([{ role: 'user', content: 'abcd' }])).toBe(2);
  expect(trialEstimate([{ role: 'system', content: '物語' }, { role: 'user', content: 'a' }])).toBe(2 + 1);
  expect(trialEstimate([])).toBe(0);
});

test('a non-Latin story under the chars/4 estimate is still too long for the trial', () => {
  const s = standIn();
  const { db, adb, storyId, threadId } = setup({ baseUrl: s.url });
  chapters.add(db, storyId, '物'.repeat(8500), 'imported');
  const ctx = (() => {
    try {
      return contextFor(db, storyId, { kind: 'brainstorm', question: 'What next?' }, {});
    } catch {
      return null;
    }
  })();
  expect(ctx).toBeNull();
  const e = refusal(() => ask(db, {}, threadId, 'What next?')) as UserError;
  expect(e.message).toBe('This story is too long for the free trial. Add your own key to go on.');
  expect(e.status).toBe(413);
  expect(attempts(adb, 'brainstorm')).toBe(0);
  expect(s.chats()).toHaveLength(0);
  // the local meter keeps its chars/4 estimate, well under the cap
  expect(estimateTokens([{ role: 'assistant', content: '物'.repeat(8500) }])).toBeLessThan(8000 / 2);
});

test('an English story that fits runs on the trial, and the reserve is trialEstimate plus the cap', async () => {
  const s = standIn();
  s.mode = 'hang';
  const { db, adb, storyId, threadId } = setup({ baseUrl: s.url });
  chapters.add(db, storyId, 'word '.repeat(3000), 'imported');
  const r = ask(db, {}, threadId, 'What next?');
  await firstText(db, r.generationId);
  const row = adb.query('SELECT reserved FROM trial_use WHERE trial_key = ? AND kind = ?').get(trialFingerprint(EMAIL), 'brainstorm') as { reserved: number };
  expect(row.reserved).toBe(trialEstimate(sent(db, r.generationId)) + 1500);
  expect(trialToday(adb).tokens).toBe(row.reserved);
  abortGeneration(db, r.generationId);
  await ended(db, r.generationId);
  expect(s.chats()).toHaveLength(1);
});

test('without usage a run is charged trialEstimate plus the UTF-8 bytes of its text by threes', async () => {
  const s = standIn();
  s.mode = 'hang';
  const { db, adb, threadId } = setup({ baseUrl: s.url });
  const r = ask(db, {}, threadId, 'What next?');
  await firstText(db, r.generationId);
  abortGeneration(db, r.generationId);
  await ended(db, r.generationId);
  // the stand-in sent "Some text" (9 bytes) and no usage
  expect(trialToday(adb).tokens).toBe(trialEstimate(sent(db, r.generationId)) + 3);
});

test('a global writer with a connection keeps a story override without one off the trial', () => {
  const { db, storyId } = setup();
  const id = connections.save(db, { name: 'Mine', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-own' });
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: id, model: 'own-model' });
  writerSettings.setOverride(db, storyId, true);
  writerSettings.update(db, writerSettings.override(db, storyId)!.id, { connection_id: null });
  for (const purpose of ['brainstorm', 'chapter'] as const) {
    const e = refusal(() => resolveModel('writer', db, storyId, {}, purpose));
    expect(e).toBeInstanceOf(NotConfiguredError);
    expect((e as NotConfiguredError).overridden).toBe(true);
  }
});

test('a story override without a connection uses the trial while the global writer has none either (or a gone one)', () => {
  const { db, storyId } = setup();
  writerSettings.setOverride(db, storyId, true);
  expect(resolveModel('writer', db, storyId, {}, 'brainstorm').trial?.kind).toBe('brainstorm');
  const id = connections.save(db, { name: 'Gone', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-own' });
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: id, model: 'm' });
  connections.remove(db, id);
  expect(resolveModel('writer', db, storyId, {}, 'chapter').trial?.kind).toBe('chapter');
});

// --- the free editor check ------------------------------------------------------------------------------------------

const DRAFT_TEXT = 'Mara climbed the stairs with two lamps.\n\nThe fog drew back.';

/** A draft holding DRAFT_TEXT (or the given text) in the story's active thread. */
function draftIn(db: Database, threadId: number, text = DRAFT_TEXT): number {
  const draft = drafts.create(db, threadId, 'g');
  db.query('UPDATE drafts SET generated_text = ? WHERE id = ?').run(text, draft.id);
  return draft.id;
}

/** Saves a connection and points the editor at it with a model. */
function ownEditor(db: Database, baseUrl: string) {
  const id = connections.save(db, { name: 'Mine', baseUrl, apiKey: 'sk-own' });
  editorSettings.update(db, editorSettings.global(db).id, { connection_id: id, model: 'own-editor' });
  return id;
}

test('resolveModel: the editor check runs on the trial with the editor model, the check cap and the editor temperature', () => {
  const { db, adb, storyId } = setup();
  const r = resolveModel('editor', db, storyId, {}, 'check');
  expect(r.conn.name).toBe('Free trial');
  expect(r.settings.model).toBe('tiny-editor');
  expect(r.settings.max_tokens).toBe(2000);
  expect(r.settings.reasoning_effort).toBe('off');
  expect(r.settings.temperature).toBe(editorSettings.global(db).temperature);
  expect(r.trial?.kind).toBe('check');
  expect(attempts(adb, 'check')).toBe(0);
});

test('resolveModel: the editor is on the trial only for a check, and the writer never for one', () => {
  const { db, storyId } = setup();
  for (const purpose of ['brainstorm', 'chapter', 'other'] as Purpose[]) {
    const e = refusal(() => resolveModel('editor', db, storyId, {}, purpose)) as UserError;
    expect(e.message).toBe(NEEDS_KEY);
    expect(e.extra?.link).toEqual(LINK);
  }
  expect(refusal(() => resolveModel('writer', db, storyId, {}, 'check')).message).toBe(NEEDS_KEY);
});

test('resolveModel: a used check with no connection is refused with its sentence; with a connection row it is not configured', () => {
  const { db, adb, storyId } = setup();
  const key = trialFingerprint(EMAIL);
  const policy = trialPolicyFor(adb, config('http://127.0.0.1:9/v1'), EMAIL);
  policy.finish('check', policy.begin('check', 10), { text: true, tokens: 5 });
  expect(trialState(adb, key).check).toBe('used');
  const e = refusal(() => resolveModel('editor', db, storyId, {}, 'check')) as UserError;
  expect(e.message).toBe('That was the free editor check. Add your own key to check more.');
  expect(e.status).toBe(409);
  expect(e.extra?.link).toEqual(LINK);
  connections.save(db, { name: 'Mine', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-own' });
  expect(refusal(() => resolveModel('editor', db, storyId, {}, 'check'))).toBeInstanceOf(NotConfiguredError);
});

test('an editor with its own connection never uses the trial, not even through a story override without one', async () => {
  const s = standIn();
  s.mode = 'findings';
  const { db, adb, storyId, threadId } = setup({ baseUrl: s.url });
  ownEditor(db, s.url);
  const r = resolveModel('editor', db, storyId, {}, 'check');
  expect(r.trial).toBeNull();
  expect(r.conn.name).toBe('Mine');
  editorSettings.setOverride(db, storyId, true);
  editorSettings.update(db, editorSettings.override(db, storyId)!.id, { connection_id: null });
  expect(refusal(() => resolveModel('editor', db, storyId, {}, 'check'))).toBeInstanceOf(NotConfiguredError);
  editorSettings.setOverride(db, storyId, false);
  const { generationId } = startCheck(db, {}, draftIn(db, threadId));
  expect(await ended(db, generationId)).toBe('done');
  expect(s.chats()[0]!.headers.authorization).toBe('Bearer sk-own');
  expect(state(adb).check).toBe('left');
  expect(attempts(adb, 'check')).toBe(0);
});

test('a check on the trial end to end: wrapped, capped, read into findings, then refused with the used sentence', async () => {
  const s = standIn();
  s.mode = 'findings';
  const { db, adb, threadId } = setup({ baseUrl: s.url });
  const draftId = draftIn(db, threadId);
  const r = startCheck(db, {}, draftId);
  expect(await ended(db, r.generationId)).toBe('done');
  const sent = s.chats()[0]!;
  expect(sent.headers.authorization).toBe(`Bearer ${KEY}`);
  expect(sent.body.model).toBe('tiny-editor');
  expect(sent.body.max_tokens).toBe(2000);
  const msgs = sent.body.messages as { role: string; content: string }[];
  expect(msgs[0]!.role).toBe('system');
  expect(msgs[0]!.content.startsWith(TRIAL_WRAPPING + '\n\n')).toBe(true);
  expect(msgs.some((m) => m.content.includes(TRIAL_LENGTH_LINE))).toBe(false);
  expect(latestCheck(db, draftId)!.outcome).toBe('ok');
  expect(findings.list(db, draftId).map((f) => f.title)).toEqual(['One lamp']);
  expect(state(adb)).toEqual({ brainstorm: 'left', chapter: 'left', check: 'used' });
  expect(trialToday(adb).tokens).toBe(360);
  const rows = db.query('SELECT request_json FROM generations').all() as { request_json: string }[];
  expect(rows.some((row) => row.request_json.includes(KEY))).toBe(false);

  const checks = count(db, 'checks');
  const e = refusal(() => startCheck(db, {}, draftId)) as UserError;
  expect(e.message).toBe('That was the free editor check. Add your own key to check more.');
  expect(e.status).toBe(409);
  expect(e.extra?.link).toEqual(LINK);
  expect(count(db, 'checks')).toBe(checks);
  expect(s.chats()).toHaveLength(1);
});

test('a trial check cut at its cap is recorded as cut, and the check is used', async () => {
  const s = standIn();
  s.mode = 'cut';
  const { db, adb, threadId } = setup({ baseUrl: s.url });
  const draftId = draftIn(db, threadId);
  expect(await ended(db, startCheck(db, {}, draftId).generationId)).toBe('done');
  expect(latestCheck(db, draftId)!.outcome).toBe('cut');
  expect(state(adb).check).toBe('used');
});

test('a draft too long for the trial check is refused before any call, and nothing is counted', () => {
  const { db, adb, threadId } = setup({ inputTokens: 200 });
  const draftId = draftIn(db, threadId, 'The keeper counted the gulls again. '.repeat(60));
  const checks = count(db, 'checks');
  const e = refusal(() => startCheck(db, {}, draftId)) as UserError;
  expect(e.message).toBe('This story is too long for the free trial. Add your own key to go on.');
  expect(e.status).toBe(413);
  expect(count(db, 'checks')).toBe(checks);
  expect(attempts(adb, 'check')).toBe(0);
});
