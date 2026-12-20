import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { loadConfig } from '../src/lib/server/config';
import { createData } from '../src/lib/server/data';
import type { ChatParams, Conn } from '../src/lib/server/llm/client';
import { stories } from '../src/lib/server/stories/repo';
import { getGeneration, markInterrupted, startGeneration, subscribe, type ChatTarget } from '../src/lib/server/workbench/generations';
import { GET as stream } from '../src/routes/generations/[id]/stream/+server';
import { POST as abort } from '../src/routes/api/generations/[id]/abort/+server';
import { load as requestLoad } from '../src/routes/generations/[id]/request/+page.server';
import { GET as requestJson } from '../src/routes/generations/[id]/request.json/+server';
import { testDb } from './helpers/db';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';
import { parseSse } from './helpers/sse';

setDefaultTimeout(20_000);

// The routes reach the database through runtime(); point its process-wide slot at a test database instead.
const SLOT = Symbol.for('openquire.runtime');
const slot = globalThis as unknown as Record<symbol, unknown>;
let db: Database;
let saved: unknown;
beforeAll(() => {
  saved = slot[SLOT];
});
afterAll(() => {
  slot[SLOT] = saved;
});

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
function provider(reply: MockReply): Conn {
  const m = startMockOpenAI({ chat: () => reply });
  stops.push(m.stop);
  return { name: 'mock', baseUrl: m.url, apiKey: null, timeoutMs: 5000, extraHeaders: {} };
}

/** A fresh database behind runtime(), with a story, its active thread and an empty assistant message. */
function setup() {
  db = testDb();
  slot[SLOT] = { config: loadConfig({ OPENQUIRE_DB: ':memory:' }), data: createData(db, {}), db };
  const storyId = stories.create(db, 1, { title: 'T', newCharacters: ['Mara'] });
  const threadId = (db.query('SELECT id FROM threads WHERE story_id = ?').get(storyId) as { id: number }).id;
  db.query("INSERT INTO messages (thread_id, role, content) VALUES (?, 'user', 'hi')").run(threadId);
  const messageId = Number(db.query("INSERT INTO messages (thread_id, role) VALUES (?, 'assistant')").run(threadId).lastInsertRowid);
  return { threadId, messageId, target: { kind: 'brainstorm', messageId } as ChatTarget };
}

/** Resolves with the end status once the generation finishes (immediately if it already has). */
function ended(id: number): Promise<string> {
  return new Promise((resolve) => {
    const r = getGeneration(db, id);
    if (r && !['pending', 'streaming'].includes(r.status)) return resolve(r.status);
    subscribe(db, id, { onDelta() {}, onEnd: (s) => resolve(s) });
  });
}

/** Calls a route handler with just the id parameter, as SvelteKit would; a thrown HTTP error becomes its status. */
async function call<T>(handler: (event: never) => T | Promise<T>, id: string): Promise<T | { status: number }> {
  try {
    return await handler({ params: { id } } as never);
  } catch (e) {
    if (e && typeof e === 'object' && 'status' in e) return { status: (e as { status: number }).status };
    throw e;
  }
}

test('the stream of a running generation sends JSON deltas, then one end, as an uncached event stream', async () => {
  const conn = provider({ stream: [{ delayMs: 50 }, chunk({ reasoning: 'a<b' }), chunk({ content: '<i>Hi</i>' }), { delayMs: 50 }, chunk({ content: '!' }, 'stop'), '[DONE]'] });
  const { threadId, target } = setup();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  const res = (await call(stream, String(id))) as Response;
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('text/event-stream');
  expect(res.headers.get('cache-control')).toBe('no-store');
  const items = parseSse(await res.text());
  const deltas = items.filter((i) => 'event' in i && i.event === 'delta').map((i) => (i as { data: unknown }).data);
  expect(deltas).toEqual([{ reasoning: 'a<b' }, { content: '<i>Hi</i>' }, { content: '!' }]);
  expect(items.at(-1)).toEqual({ event: 'end', data: { status: 'done' } });
});

test('the stream of a finished generation is one end; an unknown id is a 404', async () => {
  const conn = provider({ stream: [chunk({ content: 'Done' }, 'stop'), '[DONE]'] });
  const { threadId, target } = setup();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  await ended(id);
  const res = (await call(stream, String(id))) as Response;
  expect(parseSse(await res.text())).toEqual([{ event: 'end', data: { status: 'done' } }]);
  expect(await call(stream, '999')).toEqual({ status: 404 });
  expect(await call(stream, 'abc')).toEqual({ status: 404 });
});

test('after a server restart, a generation left streaming keeps its text and its stream answers one interrupted end', async () => {
  const { threadId, messageId } = setup();
  db.query("UPDATE messages SET content = 'Half a sen' WHERE id = ?").run(messageId);
  const id = Number(
    db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES ('brainstorm', ?, ?, 'streaming', '{}')").run(threadId, messageId)
      .lastInsertRowid,
  );
  markInterrupted(db); // what runtime() does on startup
  const res = (await call(stream, String(id))) as Response;
  expect(parseSse(await res.text())).toEqual([{ event: 'end', data: { status: 'error', error: 'Interrupted (server restarted)' } }]);
  expect((db.query('SELECT content FROM messages WHERE id = ?').get(messageId) as { content: string }).content).toBe('Half a sen');
});

test('the browser going away does not abort the generation', async () => {
  const conn = provider({ stream: [chunk({ content: 'one ' }), { delayMs: 200 }, chunk({ content: 'two' }, 'stop'), '[DONE]'] });
  const { threadId, messageId, target } = setup();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  const res = (await call(stream, String(id))) as Response;
  const reader = res.body!.getReader();
  await reader.read();
  await reader.cancel();
  expect(await ended(id)).toBe('done');
  expect((db.query('SELECT content FROM messages WHERE id = ?').get(messageId) as { content: string }).content).toBe('one two');
});

test('abort answers 204 and stops the run with its partial text kept; an unknown id is a 404', async () => {
  const conn = provider({ stream: [chunk({ content: 'Part' }), { delayMs: 2000 }, chunk({ content: 'never' }, 'stop'), '[DONE]'] });
  const { threadId, messageId, target } = setup();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  const status = await new Promise<string>((resolve) => {
    let sent = false;
    subscribe(db, id, {
      onDelta() {
        if (sent) return;
        sent = true;
        void Promise.resolve(call(abort, String(id))).then((r) => expect((r as Response).status).toBe(204));
      },
      onEnd: (s) => resolve(s),
    });
  });
  expect(status).toBe('aborted');
  expect((db.query('SELECT content FROM messages WHERE id = ?').get(messageId) as { content: string }).content).toBe('Part');
  expect(getGeneration(db, id)).toMatchObject({ status: 'aborted', error: null });
  expect(await call(abort, '999')).toEqual({ status: 404 });
  // aborting a finished run is a no-op
  expect(((await call(abort, String(id))) as Response).status).toBe(204);
});

test('what was sent: parameters, each message in order, the estimate and the usage; unknown id is a 404', async () => {
  const conn = provider({ stream: [chunk({ content: 'ok' }, 'stop'), usage, '[DONE]'] });
  const { threadId, target } = setup();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  await ended(id);
  const view = await call(requestLoad as (e: never) => unknown, String(id));
  expect(view).toEqual({
    model: 'mock-model',
    temperature: '0.7',
    maxTokens: '500',
    reasoning: 'low',
    messages: [
      { role: 'system', content: 'You are Mara.' },
      { role: 'user', content: 'What if <b>the inn</b> burns?' },
    ],
    estimate: 11, // ceil(42 chars / 4)
    usage: 'Usage: 12 prompt tokens, 3 completion tokens',
    clearedText: null,
  });
  expect(await call(requestLoad as (e: never) => unknown, '999')).toEqual({ status: 404 });
  expect(await call(requestLoad as (e: never) => unknown, 'x')).toEqual({ status: 404 });
});

test('what was sent as JSON (the panel in a card) is the page view; an unknown id is a plain-text 404', async () => {
  const conn = provider({ stream: [chunk({ content: 'ok' }, 'stop'), usage, '[DONE]'] });
  const { threadId, target } = setup();
  const id = startGeneration(db, { scope: { threadId }, target, conn, params });
  await ended(id);
  const res = (await call(requestJson, String(id))) as Response;
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual(await call(requestLoad as (e: never) => unknown, String(id)));
  for (const bad of ['999', 'x']) {
    const missing = (await call(requestJson, bad)) as Response;
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-type')).toStartWith('text/plain');
    expect(await missing.text()).toBe('Generation not found');
  }
});

test('usage without a report, and with reasoning tokens', async () => {
  const { threadId, messageId } = setup();
  const body = { model: 'm', temperature: 1, max_tokens: 10, reasoning: { effort: 'high' }, messages: [] };
  const insert = (u: string | null) => {
    db.query('UPDATE messages SET usage_json = ? WHERE id = ?').run(u, messageId);
    return Number(
      db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES ('brainstorm', ?, ?, 'done', ?)").run(threadId, messageId, JSON.stringify(body))
        .lastInsertRowid,
    );
  };
  const none = (await call(requestLoad as (e: never) => unknown, String(insert(null)))) as { usage: string; reasoning: string };
  expect(none.usage).toBe('Usage: not reported');
  expect(none.reasoning).toBe('high');
  const withReasoning = (await call(requestLoad as (e: never) => unknown, String(insert(JSON.stringify({ promptTokens: 5, completionTokens: 9, reasoningTokens: 4 }))))) as {
    usage: string;
  };
  expect(withReasoning.usage).toBe('Usage: 5 prompt tokens, 9 completion tokens (4 reasoning)');
});
