import { afterEach, expect, setDefaultTimeout, spyOn, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import type { ChatParams, Conn } from '../src/lib/server/llm/client';
import { stories } from '../src/lib/server/stories/repo';
import {
  BusyError,
  DraftBusyError,
  abortGeneration,
  getGeneration,
  isRunning,
  isThreadBusy,
  latestGenerationFor,
  liveGenerationId,
  markInterrupted,
  startGeneration,
  liveStoryGenerationId,
  StoryBusyError,
  PictureBusyError,
  startPictureGeneration,
  subscribe,
  type ChatTarget,
} from '../src/lib/server/workbench/generations';
import { characters } from '../src/lib/server/characters/repo';
import { buildImageBody, type ImageRequest } from '../src/lib/server/pictures/images';
import { testDb } from './helpers/db';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';

setDefaultTimeout(20_000);

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const params: ChatParams = {
  model: 'mock-model',
  messages: [
    { role: 'system', content: 'You are Mara.' },
    { role: 'user', content: 'What if <b>the inn</b> burns?' },
  ],
  temperature: 0.7,
  maxTokens: 500,
  reasoningEffort: 'low',
};
const chunk = (delta: object, finish?: string) => ({ choices: [{ delta, ...(finish ? { finish_reason: finish } : {}) }] });
const usage = { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } };

/** Starts a mock provider whose chat replies with the given stream, and returns a Conn for it. */
function provider(reply: MockReply) {
  const m = startMockOpenAI({ chat: () => reply });
  stops.push(m.stop);
  const conn: Conn = { name: 'mock', baseUrl: m.url, apiKey: null, timeoutMs: 5000, extraHeaders: {} };
  return { conn, requests: m.requests };
}

/** A story with its active thread and an empty assistant message to stream into. */
function setup() {
  const db = testDb();
  const storyId = stories.create(db, 1, { title: 'T', newCharacters: ['Mara'] });
  const threadId = (db.query('SELECT id FROM threads WHERE story_id = ?').get(storyId) as { id: number }).id;
  db.query("INSERT INTO messages (thread_id, role, content) VALUES (?, 'user', 'hi')").run(threadId);
  const messageId = Number(db.query("INSERT INTO messages (thread_id, role) VALUES (?, 'assistant')").run(threadId).lastInsertRowid);
  return { db, threadId, messageId, target: { kind: 'brainstorm', messageId } as ChatTarget };
}

/** Resolves with the end status once the generation finishes (immediately if it already has). */
function ended(db: Database, id: number): Promise<{ status: string; error?: string }> {
  return new Promise((resolve) => {
    const row = getGeneration(db, id);
    if (row && !['pending', 'streaming'].includes(row.status)) return resolve({ status: row.status, error: row.error ?? undefined });
    subscribe(db, id, { onDelta() {}, onEnd: (status, error) => resolve({ status, error }) });
  });
}

const message = (db: Database, id: number) =>
  db.query('SELECT content, reasoning, model, usage_json FROM messages WHERE id = ?').get(id) as { content: string; reasoning: string; model: string | null; usage_json: string | null };

test('success streams deltas, persists text, usage and done', async () => {
  const { conn } = provider({ stream: [chunk({ reasoning: 'hmm' }), chunk({ content: 'Hel' }), chunk({ content: 'lo' }, 'stop'), usage, '[DONE]'] });
  const { db, threadId, messageId, target } = setup();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  let content = '';
  let reasoning = '';
  const end = await new Promise<string>((resolve) =>
    subscribe(db, id, {
      onDelta(d) {
        content += d.content ?? '';
        reasoning += d.reasoning ?? '';
      },
      onEnd: (s) => resolve(s),
    }),
  );
  expect(end).toBe('done');
  expect(content).toBe('Hello');
  expect(reasoning).toBe('hmm');
  const m = message(db, messageId);
  expect(m.content).toBe('Hello');
  expect(m.reasoning).toBe('hmm');
  expect(m.model).toBe('mock-model');
  expect(JSON.parse(m.usage_json!)).toEqual({ promptTokens: 12, completionTokens: 3 });
  const g = getGeneration(db, id)!;
  expect(g).toMatchObject({ kind: 'brainstorm', thread_id: threadId, target_id: messageId, status: 'done', error: null });
  expect((db.query('SELECT finished_at FROM generations WHERE id = ?').get(id) as { finished_at: string | null }).finished_at).not.toBeNull();
  expect(isThreadBusy(db, threadId)).toBe(false);
});

test('draft target fills generated_text and reasoning, never edited_text', async () => {
  const { conn } = provider({ stream: [chunk({ reasoning: 'plan' }), chunk({ content: '# Chapter 1' }, 'stop'), '[DONE]'] });
  const { db, threadId } = setup();
  const draftId = Number(db.query("INSERT INTO drafts (thread_id, version, guide_snapshot) VALUES (?, 1, 'g')").run(threadId).lastInsertRowid);
  const id = startGeneration(db, { scope: { threadId }, target: { kind: 'draft', draftId }, conn, params });
  expect((await ended(db, id)).status).toBe('done');
  expect(db.query('SELECT generated_text, edited_text, reasoning, model FROM drafts WHERE id = ?').get(draftId)).toEqual({
    generated_text: '# Chapter 1',
    edited_text: null,
    reasoning: 'plan',
    model: 'mock-model',
  });
  expect(getGeneration(db, id)).toMatchObject({ kind: 'draft', target_id: draftId });
});

test('request_json is exactly what was sent', async () => {
  const { conn, requests } = provider({ stream: [chunk({ content: 'ok' }, 'stop'), '[DONE]'] });
  const { db, threadId, target } = setup();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  await ended(db, id);
  expect(JSON.parse(getGeneration(db, id)!.request_json)).toEqual(requests[0]!.body);
});

test('mid-stream provider error keeps partial text and records error', async () => {
  const { conn } = provider({ stream: [chunk({ content: 'Part' }), { error: { code: 502, message: 'Provider returned error' } }] });
  const { db, threadId, messageId, target } = setup();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  expect(await ended(db, id)).toEqual({ status: 'error', error: 'mock 502: Provider returned error' });
  expect(message(db, messageId).content).toBe('Part');
  expect(getGeneration(db, id)).toMatchObject({ status: 'error', error: 'mock 502: Provider returned error' });
});

test('cut connection keeps partial text', async () => {
  const { conn } = provider({ stream: [chunk({ content: 'Half a sen' }), { cut: true }] });
  const { db, threadId, messageId, target } = setup();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  expect((await ended(db, id)).status).toBe('error');
  expect(message(db, messageId).content).toBe('Half a sen');
  expect(getGeneration(db, id)!.error).toMatch(/^mock: /);
});

test('partial text is flushed to the row while streaming', async () => {
  // The provider pauses far longer than the 1s flush interval, so the row must show the partial text mid-stream.
  const { conn } = provider({ stream: [chunk({ content: 'Part' }), { delayMs: 10_000 }, chunk({ content: '!' }, 'stop'), '[DONE]'] });
  const { db, threadId, messageId, target } = setup();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && message(db, messageId).content !== 'Part') await Bun.sleep(25);
  expect(message(db, messageId).content).toBe('Part');
  expect(getGeneration(db, id)!.status).toBe('streaming');
  abortGeneration(db, id);
  expect((await ended(db, id)).status).toBe('aborted');
  expect(message(db, messageId).content).toBe('Part');
});

test('late subscriber gets replay then live', async () => {
  const { conn } = provider({ stream: [chunk({ reasoning: 'th' }), chunk({ content: 'Hel' }), { delayMs: 200 }, chunk({ reasoning: 'ink' }), chunk({ content: 'lo' }, 'stop'), '[DONE]'] });
  const { db, threadId, target } = setup();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  const late = { content: '', reasoning: '', status: '' };
  await new Promise<void>((resolve) => {
    let joined = false;
    const off = subscribe(db, id, {
      onDelta(d) {
        if (joined || !d.content) return;
        joined = true;
        off();
        // join after the first content chunk has arrived
        setTimeout(() =>
          subscribe(db, id, {
            onDelta(x) {
              late.content += x.content ?? '';
              late.reasoning += x.reasoning ?? '';
            },
            onEnd(s) {
              late.status = s;
              resolve();
            },
          }),
        );
      },
      onEnd() {},
    });
  });
  expect(late).toEqual({ content: 'Hello', reasoning: 'think', status: 'done' });
});

test('a listener going away does not abort', async () => {
  const { conn } = provider({ stream: [chunk({ content: 'one ' }), { delayMs: 200 }, chunk({ content: 'two' }, 'stop'), '[DONE]'] });
  const { db, threadId, messageId, target } = setup();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  await new Promise<void>((resolve) => {
    const off = subscribe(db, id, {
      onDelta() {
        off();
        resolve();
      },
      onEnd() {},
    });
  });
  expect((await ended(db, id)).status).toBe('done');
  expect(message(db, messageId).content).toBe('one two');
});

test('abort keeps partial text, status aborted', async () => {
  const { conn } = provider({ stream: [chunk({ content: 'Part' }), { delayMs: 2000 }, chunk({ content: 'never' }, 'stop'), '[DONE]'] });
  const { db, threadId, messageId, target } = setup();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  const status = await new Promise<string>((resolve) => {
    let sent = false;
    subscribe(db, id, {
      onDelta() {
        if (sent) return;
        sent = true;
        abortGeneration(db, id);
      },
      onEnd: (s) => resolve(s),
    });
  });
  expect(status).toBe('aborted');
  expect(message(db, messageId).content).toBe('Part');
  expect(getGeneration(db, id)).toMatchObject({ status: 'aborted', error: null });
  abortGeneration(db, id); // aborting a finished run is a no-op
});

test('second generation on a busy thread throws BusyError', async () => {
  const { conn } = provider({ stream: [{ delayMs: 1000 }, chunk({ content: 'x' }, 'stop'), '[DONE]'] });
  const { db, threadId, target } = setup();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  expect(isThreadBusy(db, threadId)).toBe(true);
  expect(() => startGeneration(db, { scope: { threadId }, target, conn, params })).toThrow(BusyError);
  expect((db.query('SELECT COUNT(*) AS n FROM generations').get() as { n: number }).n).toBe(1);
  abortGeneration(db, id);
  expect((await ended(db, id)).status).toBe('aborted');
  expect(isThreadBusy(db, threadId)).toBe(false);
});

test('stale streaming rows are marked interrupted on startup', () => {
  const { db, threadId, messageId } = setup();
  const insert = db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES ('brainstorm', ?, ?, ?, '{}')");
  const ids = ['pending', 'streaming', 'done'].map((s) => Number(insert.run(threadId, messageId, s).lastInsertRowid));
  markInterrupted(db);
  expect(ids.map((i) => getGeneration(db, i)).map((g) => [g!.status, g!.error])).toEqual([
    ['error', 'Interrupted (server restarted)'],
    ['error', 'Interrupted (server restarted)'],
    ['done', null],
  ]);
  expect(isThreadBusy(db, threadId)).toBe(false);
});

test('liveGenerationId is the open generation of a thread, null once it ends', async () => {
  const { conn } = provider({ stream: [{ delayMs: 1000 }, chunk({ content: 'x' }, 'stop'), '[DONE]'] });
  const { db, threadId, target } = setup();
  expect(liveGenerationId(db, threadId)).toBeNull();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  expect(liveGenerationId(db, threadId)).toBe(id);
  expect(liveGenerationId(db, threadId + 1000)).toBeNull();
  abortGeneration(db, id);
  await ended(db, id);
  expect(liveGenerationId(db, threadId)).toBeNull();
});

test('latestGenerationFor returns the newest generation of a target, or null', async () => {
  const { conn } = provider({ stream: [chunk({ content: 'ok' }, 'stop'), '[DONE]'] });
  const { db, threadId } = setup();
  const draftId = Number(db.query("INSERT INTO drafts (thread_id, version, guide_snapshot) VALUES (?, 1, 'g')").run(threadId).lastInsertRowid);
  expect(latestGenerationFor(db, 'draft', draftId)).toBeNull();
  const first = startGeneration(db, { scope: { threadId }, target: { kind: 'draft', draftId }, conn, params });
  await ended(db, first);
  const second = startGeneration(db, { scope: { threadId }, target: { kind: 'draft', draftId }, conn, params });
  await ended(db, second);
  expect(latestGenerationFor(db, 'draft', draftId)).toMatchObject({ id: second, kind: 'draft', target_id: draftId });
  expect(latestGenerationFor(db, 'brainstorm', draftId)).toBeNull();
});

test('a re-imported module instance still sees runs started through the first', async () => {
  const { conn } = provider({ stream: [{ delayMs: 1000 }, chunk({ content: 'x' }, 'stop'), '[DONE]'] });
  const { db, threadId, target } = setup();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  // a query string gives a fresh module instance; the variable keeps the type checker from resolving it
  const fresh = '../src/lib/server/workbench/generations.ts?again';
  const again = (await import(fresh)) as typeof import('../src/lib/server/workbench/generations');
  expect(again.isRunning(db, id)).toBe(true);
  abortGeneration(db, id);
  await ended(db, id);
  expect(again.isRunning(db, id)).toBe(false);
  expect(isRunning(db, id)).toBe(false);
});

test('onEnd runs once with the end status, after the row is updated and before listeners end', async () => {
  const { conn } = provider({ stream: [chunk({ content: 'ok' }, 'stop'), usage, '[DONE]'] });
  const { db, threadId, messageId, target } = setup();
  const calls: { status: string; row: string; content: string; model: string | null }[] = [];
  const order: string[] = [];
  const id = startGeneration(db, {
    scope: { threadId },
    target,
    conn,
    params,
    onEnd: (status) => {
      order.push('onEnd');
      calls.push({ status, row: getGeneration(db, id)!.status, content: message(db, messageId).content, model: message(db, messageId).model });
    },
  });
  await new Promise<void>((resolve) => subscribe(db, id, { onDelta() {}, onEnd: () => (order.push('listener'), resolve()) }));
  expect(calls).toEqual([{ status: 'done', row: 'done', content: 'ok', model: 'mock-model' }]);
  expect(order).toEqual(['onEnd', 'listener']);
});

test('onEnd gets an aborted status too', async () => {
  const { conn } = provider({ stream: [chunk({ content: 'Part' }), { delayMs: 2000 }, '[DONE]'] });
  const { db, threadId, target } = setup();
  const seen: string[] = [];
  const id = startGeneration(db, { scope: { threadId }, target, conn, params, onEnd: (s) => seen.push(s) });
  await Bun.sleep(50);
  abortGeneration(db, id);
  expect((await ended(db, id)).status).toBe('aborted');
  expect(seen).toEqual(['aborted']);
});

test('a throwing onEnd is logged and listeners still get their end', async () => {
  const { conn } = provider({ stream: [chunk({ content: 'ok' }, 'stop'), '[DONE]'] });
  const { db, threadId, target } = setup();
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  try {
    const id = startGeneration(db, {
      scope: { threadId },
      target,
      conn,
      params,
      onEnd: () => {
        throw new Error('boom');
      },
    });
    const status = await new Promise<string>((resolve) => subscribe(db, id, { onDelta() {}, onEnd: (s) => resolve(s) }));
    expect(status).toBe('done');
    expect(getGeneration(db, id)!.status).toBe('done');
    expect(logged).toHaveBeenCalledTimes(1);
    expect((logged.mock.calls[0]![0] as Error).message).toBe('boom');
  } finally {
    logged.mockRestore();
  }
});

test('check and rewrite targets write into checks.reply and rewrites.text', async () => {
  const { conn } = provider({ stream: [chunk({ content: 'reply' }, 'stop'), '[DONE]'] });
  const { db, threadId } = setup();
  const draftId = Number(db.query("INSERT INTO drafts (thread_id, version, guide_snapshot) VALUES (?, 1, 'g')").run(threadId).lastInsertRowid);
  const checkId = Number(db.query('INSERT INTO checks (draft_id, step_id) VALUES (?, 1)').run(draftId).lastInsertRowid);
  const a = startGeneration(db, { scope: { threadId }, target: { kind: 'check', checkId }, conn, params });
  await ended(db, a);
  expect(db.query('SELECT reply, model FROM checks WHERE id = ?').get(checkId)).toEqual({ reply: 'reply', model: 'mock-model' });
  expect(getGeneration(db, a)).toMatchObject({ kind: 'check', target_id: checkId });
  const rewriteId = Number(
    db.query("INSERT INTO rewrites (draft_id, step_id, from_par, to_par, original, instruction) VALUES (?, 1, 1, 1, 'o', 'i')").run(draftId).lastInsertRowid,
  );
  const b = startGeneration(db, { scope: { threadId }, target: { kind: 'rewrite', rewriteId }, conn, params });
  await ended(db, b);
  expect(db.query('SELECT text FROM rewrites WHERE id = ?').get(rewriteId)).toEqual({ text: 'reply' });
  expect(getGeneration(db, b)).toMatchObject({ kind: 'rewrite', target_id: rewriteId });
});

/** A notes run row for a story. */
function notesRun(db: Database, storyId: number): number {
  return Number(db.query("INSERT INTO notes_runs (story_id, kind) VALUES (?, 'distill')").run(storyId).lastInsertRowid);
}

test('a story-scoped notes generation streams into notes_runs, stores usage and calls onEnd', async () => {
  const { conn } = provider({ stream: [chunk({ reasoning: 'weighing' }), chunk({ content: '{"suggestions":[]}' }, 'stop'), usage, '[DONE]'] });
  const { db } = setup();
  const storyId = (db.query('SELECT id FROM stories').get() as { id: number }).id;
  const runId = notesRun(db, storyId);
  const ends: string[] = [];
  const id = startGeneration(db, { scope: { storyId }, target: { kind: 'notes', runId }, conn, params, onEnd: (s) => ends.push(s) });
  expect((await ended(db, id)).status).toBe('done');
  expect(ends).toEqual(['done']);
  expect(db.query('SELECT reply, reasoning, model, usage_json FROM notes_runs WHERE id = ?').get(runId)).toEqual({
    reply: '{"suggestions":[]}',
    reasoning: 'weighing',
    model: 'mock-model',
    usage_json: JSON.stringify({ promptTokens: 12, completionTokens: 3 }),
  });
  expect(getGeneration(db, id)).toMatchObject({ kind: 'notes', thread_id: null, story_id: storyId, target_id: runId });
});

test('a second story-scoped start for the same story throws StoryBusyError', async () => {
  const { conn } = provider({ stream: [{ delayMs: 1000 }, chunk({ content: 'x' }, 'stop'), '[DONE]'] });
  const { db } = setup();
  const storyId = (db.query('SELECT id FROM stories').get() as { id: number }).id;
  const first = startGeneration(db, { scope: { storyId }, target: { kind: 'notes', runId: notesRun(db, storyId) }, conn, params });
  expect(liveStoryGenerationId(db, storyId)).toBe(first);
  expect(() => startGeneration(db, { scope: { storyId }, target: { kind: 'notes', runId: notesRun(db, storyId) }, conn, params })).toThrow(StoryBusyError);
  abortGeneration(db, first);
  await ended(db, first);
  expect(liveStoryGenerationId(db, storyId)).toBeNull();
});

test('a notes run and a thread run in the same story do not block each other', async () => {
  const { conn } = provider({ stream: [{ delayMs: 1000 }, chunk({ content: 'x' }, 'stop'), '[DONE]'] });
  const { db, threadId, target } = setup();
  const storyId = (db.query('SELECT id FROM stories').get() as { id: number }).id;
  const notes = startGeneration(db, { scope: { storyId }, target: { kind: 'notes', runId: notesRun(db, storyId) }, conn, params });
  const threadFirst = startGeneration(db, { scope: { threadId }, target, conn, params });
  abortGeneration(db, threadFirst);
  await ended(db, threadFirst);
  abortGeneration(db, notes);
  await ended(db, notes);
  const threadRun = startGeneration(db, { scope: { threadId }, target, conn, params });
  expect(() => startGeneration(db, { scope: { storyId }, target: { kind: 'notes', runId: notesRun(db, storyId) }, conn, params })).not.toThrow();
  abortGeneration(db, threadRun);
  await ended(db, threadRun);
});

test('markInterrupted marks a story-scoped generation too', () => {
  const { db } = setup();
  const storyId = (db.query('SELECT id FROM stories').get() as { id: number }).id;
  const id = Number(
    db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json) VALUES ('notes', ?, 1, 'streaming', '{}')").run(storyId).lastInsertRowid,
  );
  markInterrupted(db);
  expect(getGeneration(db, id)).toMatchObject({ status: 'error', error: 'Interrupted (server restarted)' });
  expect(liveStoryGenerationId(db, storyId)).toBeNull();
});

/** An owner's library draft for a new character (no character attached). */
function draft(db: Database): number {
  return Number(db.query("INSERT INTO character_drafts (owner_id, description) VALUES (1, 'A retired lighthouse keeper.')").run().lastInsertRowid);
}

test('a library sheet run streams into character_drafts, stores usage and calls onEnd', async () => {
  const { conn } = provider({ stream: [chunk({ reasoning: 'weighing' }), chunk({ content: '{"name":"Mara"}' }, 'stop'), usage, '[DONE]'] });
  const db = testDb();
  const draftId = draft(db);
  const ends: string[] = [];
  const id = startGeneration(db, { scope: { ownerId: 1 }, target: { kind: 'sheet', draftId }, conn, params, onEnd: (s) => ends.push(s) });
  expect((await ended(db, id)).status).toBe('done');
  expect(ends).toEqual(['done']);
  expect(db.query('SELECT reply, reasoning, model, usage_json FROM character_drafts WHERE id = ?').get(draftId)).toEqual({
    reply: '{"name":"Mara"}',
    reasoning: 'weighing',
    model: 'mock-model',
    usage_json: JSON.stringify({ promptTokens: 12, completionTokens: 3 }),
  });
  expect(getGeneration(db, id)).toMatchObject({ kind: 'sheet', thread_id: null, story_id: null, owner_id: 1, target_id: draftId });
});

test('a second sheet run for the same draft while it is live throws DraftBusyError', async () => {
  const { conn } = provider({ stream: [{ delayMs: 1000 }, chunk({ content: 'x' }, 'stop'), '[DONE]'] });
  const db = testDb();
  const draftId = draft(db);
  const id = startGeneration(db, { scope: { ownerId: 1 }, target: { kind: 'sheet', draftId }, conn, params });
  let busy: unknown;
  try {
    startGeneration(db, { scope: { ownerId: 1 }, target: { kind: 'sheet', draftId }, conn, params });
  } catch (e) {
    busy = e;
  }
  expect(busy).toBeInstanceOf(DraftBusyError);
  expect((busy as DraftBusyError).draftId).toBe(draftId);
  abortGeneration(db, id);
  expect((await ended(db, id)).status).toBe('aborted');
});

test('two different drafts run at once', async () => {
  const { conn } = provider({ stream: [{ delayMs: 1000 }, chunk({ content: 'x' }, 'stop'), '[DONE]'] });
  const db = testDb();
  const first = draft(db);
  const second = draft(db);
  const a = startGeneration(db, { scope: { ownerId: 1 }, target: { kind: 'sheet', draftId: first }, conn, params });
  const b = startGeneration(db, { scope: { ownerId: 1 }, target: { kind: 'sheet', draftId: second }, conn, params });
  abortGeneration(db, a);
  abortGeneration(db, b);
  expect((await ended(db, a)).status).toBe('aborted');
  expect((await ended(db, b)).status).toBe('aborted');
});

test('a library run and a thread run do not block each other', async () => {
  const { conn } = provider({ stream: [{ delayMs: 1000 }, chunk({ content: 'x' }, 'stop'), '[DONE]'] });
  const { db, threadId, target } = setup();
  const draftId = draft(db);
  const threadRun = startGeneration(db, { scope: { threadId }, target, conn, params });
  const sheetRun = startGeneration(db, { scope: { ownerId: 1 }, target: { kind: 'sheet', draftId }, conn, params });
  abortGeneration(db, threadRun);
  abortGeneration(db, sheetRun);
  expect((await ended(db, threadRun)).status).toBe('aborted');
  expect((await ended(db, sheetRun)).status).toBe('aborted');
});

test('aborting a library sheet run leaves it aborted and keeps the partial reply', async () => {
  const { conn } = provider({ stream: [chunk({ content: 'Part' }), { delayMs: 2000 }, chunk({ content: 'never' }, 'stop'), '[DONE]'] });
  const db = testDb();
  const draftId = draft(db);
  const id = startGeneration(db, { scope: { ownerId: 1 }, target: { kind: 'sheet', draftId }, conn, params });
  const status = await new Promise<string>((resolve) => {
    let sent = false;
    subscribe(db, id, {
      onDelta() {
        if (sent) return;
        sent = true;
        abortGeneration(db, id);
      },
      onEnd: (s) => resolve(s),
    });
  });
  expect(status).toBe('aborted');
  expect(getGeneration(db, id)).toMatchObject({ status: 'aborted', error: null });
  expect(db.query('SELECT reply FROM character_drafts WHERE id = ?').get(draftId)).toEqual({ reply: 'Part' });
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const PNG_B64 = Buffer.from(PNG).toString('base64');
const imageRequest: ImageRequest = { model: 'image-model', prompt: 'A keeper of the north light.', size: '1024x1536' };

/** A mock images endpoint and a connection to it. */
function imageProvider(images: (body: any) => MockReply) {
  const m = startMockOpenAI({ images });
  stops.push(m.stop);
  const conn: Conn = { name: 'mock', baseUrl: m.url, apiKey: null, timeoutMs: 5000, extraHeaders: {} };
  return { conn, requests: m.requests };
}

/** A character and her picture draft. */
function pictureDraft(db: Database, name = 'Ilse') {
  const characterId = characters.create(db, 1, { name });
  const draftId = Number(db.query('INSERT INTO picture_drafts (character_id, prompt) VALUES (?, ?)').run(characterId, imageRequest.prompt).lastInsertRowid);
  return { characterId, draftId };
}

const pictureRow = (db: Database, draftId: number) =>
  db.query('SELECT mime, bytes FROM picture_drafts WHERE id = ?').get(draftId) as { mime: string | null; bytes: Uint8Array | null } | null;

test('a picture run stores the bytes, the exact request and done', async () => {
  const { conn, requests } = imageProvider(() => ({ status: 200, json: { data: [{ b64_json: PNG_B64 }] } }));
  const db = testDb();
  const { draftId } = pictureDraft(db);
  const id = startPictureGeneration(db, { ownerId: 1, draftId, conn, request: imageRequest });
  expect(await ended(db, id)).toEqual({ status: 'done' });
  const row = pictureRow(db, draftId)!;
  expect(row.mime).toBe('image/png');
  expect(Array.from(row.bytes!)).toEqual(Array.from(PNG));
  const g = getGeneration(db, id)!;
  expect(g).toMatchObject({ kind: 'picture', owner_id: 1, target_id: draftId, status: 'done', error: null });
  expect(JSON.parse(g.request_json)).toEqual(buildImageBody(imageRequest));
  expect(requests[0]!.body).toEqual(buildImageBody(imageRequest));
  expect((db.query('SELECT finished_at FROM generations WHERE id = ?').get(id) as { finished_at: string | null }).finished_at).not.toBeNull();
});

test('a second picture run on the same draft is refused while the first is live', async () => {
  const { conn } = imageProvider(() => ({ status: 200, json: { data: [{ b64_json: PNG_B64 }] }, delayMs: 200 }));
  const db = testDb();
  const { draftId } = pictureDraft(db);
  const id = startPictureGeneration(db, { ownerId: 1, draftId, conn, request: imageRequest });
  expect(() => startPictureGeneration(db, { ownerId: 1, draftId, conn, request: imageRequest })).toThrow(PictureBusyError);
  abortGeneration(db, id);
  expect((await ended(db, id)).status).toBe('aborted');
  expect(pictureRow(db, draftId)).toEqual({ mime: null, bytes: null });
});

test('two picture drafts run at once', async () => {
  const { conn } = imageProvider(() => ({ status: 200, json: { data: [{ b64_json: PNG_B64 }] }, delayMs: 100 }));
  const db = testDb();
  const one = pictureDraft(db, 'Ilse');
  const two = pictureDraft(db, 'Mara');
  const a = startPictureGeneration(db, { ownerId: 1, draftId: one.draftId, conn, request: imageRequest });
  const b = startPictureGeneration(db, { ownerId: 1, draftId: two.draftId, conn, request: imageRequest });
  expect((await ended(db, a)).status).toBe('done');
  expect((await ended(db, b)).status).toBe('done');
  expect(pictureRow(db, one.draftId)!.mime).toBe('image/png');
  expect(pictureRow(db, two.draftId)!.mime).toBe('image/png');
});

test('a failed picture run records the message and writes no bytes', async () => {
  const { conn } = imageProvider(() => ({ status: 404, json: { error: { message: 'no images endpoint' } } }));
  const db = testDb();
  const { draftId } = pictureDraft(db);
  const id = startPictureGeneration(db, { ownerId: 1, draftId, conn, request: imageRequest });
  const end = await ended(db, id);
  expect(end.status).toBe('error');
  expect(end.error).toBe('This connection answers, but it does not offer picture generation.');
  expect(pictureRow(db, draftId)).toEqual({ mime: null, bytes: null });
});

test('a run whose character was deleted writes nothing and does not crash', async () => {
  const { conn } = imageProvider(() => ({ status: 200, json: { data: [{ b64_json: PNG_B64 }] }, delayMs: 100 }));
  const db = testDb();
  const { characterId, draftId } = pictureDraft(db);
  const id = startPictureGeneration(db, { ownerId: 1, draftId, conn, request: imageRequest });
  db.query('DELETE FROM characters WHERE id = ?').run(characterId);
  expect((await ended(db, id)).status).toBe('done');
  expect(db.query('SELECT COUNT(*) AS n FROM picture_drafts').get()).toEqual({ n: 0 });
  expect(db.query("SELECT COUNT(*) AS n FROM generations WHERE kind = 'picture'").get()).toEqual({ n: 1 });
});


test('a picture run whose draft id is reused writes nothing into the new draft', async () => {
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9]);
  const { conn } = imageProvider((body) =>
    body.prompt === 'old'
      ? { status: 200, json: { data: [{ b64_json: Buffer.from(JPEG).toString('base64') }] }, delayMs: 300 }
      : { status: 200, json: { data: [{ b64_json: PNG_B64 }] }, delayMs: 20 },
  );
  const db = testDb();
  const oldCharacter = characters.create(db, 1, { name: 'Old' });
  const oldDraft = Number(db.query("INSERT INTO picture_drafts (character_id, prompt) VALUES (?, 'old')").run(oldCharacter).lastInsertRowid);
  const oldRun = startPictureGeneration(db, { ownerId: 1, draftId: oldDraft, conn, request: { ...imageRequest, prompt: 'old' } });
  db.query('DELETE FROM characters WHERE id = ?').run(oldCharacter);
  const newCharacter = characters.create(db, 1, { name: 'New' });
  expect(newCharacter).toBe(oldCharacter);
  const newDraft = Number(db.query("INSERT INTO picture_drafts (character_id, prompt) VALUES (?, 'new')").run(newCharacter).lastInsertRowid);
  expect(newDraft).toBe(oldDraft);
  expect((await ended(db, oldRun)).status).toBe('done');
  expect(pictureRow(db, newDraft)).toEqual({ mime: null, bytes: null });
  const newRun = startPictureGeneration(db, { ownerId: 1, draftId: newDraft, conn, request: { ...imageRequest, prompt: 'new' } });
  expect((await ended(db, newRun)).status).toBe('done');
  expect(pictureRow(db, newDraft)!.mime).toBe('image/png');
});
