import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Conn } from '../src/lib/server/llm/client';
import { startGeneration, subscribe, type ChatTarget } from '../src/lib/server/workbench/generations';
import { startMockOpenAI } from './helpers/mock-openai';
import { openDb } from '../src/lib/server/db';
import type { Database } from 'bun:sqlite';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { stories } from '../src/lib/server/stories/repo';
import { workbenchState } from '../src/lib/server/workbench/actions';
import { REQUEST_KEEP_DAYS, clearOldRequests, getGeneration, requestClearedText, tidyOnOpen } from '../src/lib/server/workbench/generations';
import { threads } from '../src/lib/server/workbench/threads';
import { requestView } from '../src/lib/server/services';
import { toRequestView } from '../src/lib/server/request-view';
import { testDb } from './helpers/db';

const NOW = new Date('2026-12-20T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

/**
 * Inserts a generation created the given number of days before NOW.
 * @param db open database
 * @param status its status
 * @param ageDays how old it is
 * @param body its request_json text
 */
function add(db: Database, status: string, ageDays: number, body: string): number {
  const created = new Date(NOW.getTime() - ageDays * DAY).toISOString().slice(0, 19).replace('T', ' ');
  return Number(db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json, created_at) VALUES ('draft', ?, 1, ?, ?, ?)").run(threadOf(db), status, body, created).lastInsertRowid);
}

/** The active thread of a story made once per database. */
const threadIds = new WeakMap<Database, number>();

/**
 * A thread id the generations can point at.
 * @param db open database
 */
function threadOf(db: Database): number {
  if (!threadIds.has(db)) threadIds.set(db, threads.active(db, stories.create(db, LOCAL_OWNER_ID, { title: 'Fog' }))!.id);
  return threadIds.get(db)!;
}

const body = (id: number) => getGeneration(testDbRef, id)!.request_json;
let testDbRef: Database;

test('clears only finished rows older than the keep time and keeps max_tokens', () => {
  const db = (testDbRef = testDb());
  const old = add(db, 'done', 8, JSON.stringify({ model: 'm', max_tokens: 500, messages: [{ role: 'user', content: 'x' }] }));
  const oldError = add(db, 'error', 30, JSON.stringify({ model: 'm' }));
  const recent = add(db, 'done', 6, '{"model":"m","max_tokens":9}');
  const live = add(db, 'streaming', 20, '{"model":"m","max_tokens":9}');
  const pending = add(db, 'pending', 20, '{"model":"m"}');
  expect(REQUEST_KEEP_DAYS).toBe(7);
  expect(clearOldRequests(db, NOW)).toBe(2);
  expect(JSON.parse(body(old))).toEqual({ cleared: true, max_tokens: 500 });
  expect(JSON.parse(body(oldError))).toEqual({ cleared: true });
  expect(body(recent)).toBe('{"model":"m","max_tokens":9}');
  expect(body(live)).toBe('{"model":"m","max_tokens":9}');
  expect(body(pending)).toBe('{"model":"m"}');
  expect(db.query('SELECT COUNT(*) AS n FROM generations').get()).toEqual({ n: 5 });
  expect(clearOldRequests(db, NOW)).toBe(0);
});

test('a body that is not valid JSON is cleared without throwing', () => {
  const db = (testDbRef = testDb());
  const id = add(db, 'done', 10, 'not json {');
  const nul = add(db, 'done', 10, 'null');
  expect(clearOldRequests(db, NOW)).toBe(2);
  expect(JSON.parse(body(id))).toEqual({ cleared: true });
  expect(JSON.parse(body(nul))).toEqual({ cleared: true });
});

test('tidyOnOpen clears, and never throws when the database cannot be used', () => {
  const db = (testDbRef = testDb());
  const id = add(db, 'done', 10, '{"max_tokens":5}');
  tidyOnOpen(db, NOW);
  expect(JSON.parse(body(id))).toEqual({ cleared: true, max_tokens: 5 });
  db.close();
  const spy = console.error;
  console.error = () => {};
  try {
    expect(() => tidyOnOpen(db, NOW)).not.toThrow();
  } finally {
    console.error = spy;
  }
});

test('requestView reports a cleared request, and the view carries the sentence built from the constant', () => {
  const db = (testDbRef = testDb());
  const id = add(db, 'done', 9, JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }));
  const live = requestView(db, id)!;
  expect(live.cleared).toBe(false);
  expect(toRequestView(live).clearedText).toBeNull();
  clearOldRequests(db, NOW);
  const view = requestView(db, id)!;
  expect(view.cleared).toBe(true);
  expect(view.messages).toEqual([]);
  expect(toRequestView(view).clearedText).toBe('The copy of this request was cleared. Requests are kept for 7 days.');
  expect(requestClearedText(3)).toContain('3 days');
});

test('an empty draft whose request was cleared still names the output limit', () => {
  const db = (testDbRef = testDb());
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'Fog' });
  const thread = threads.active(db, storyId)!;
  const draft = Number(db.query("INSERT INTO drafts (thread_id, version, generated_text, reasoning, guide_snapshot, usage_json) VALUES (?, 1, '', 'thought', '', ?)").run(thread.id, JSON.stringify({ promptTokens: 10, completionTokens: 8000 })).lastInsertRowid);
  const created = new Date(NOW.getTime() - 20 * DAY).toISOString().slice(0, 19).replace('T', ' ');
  db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json, created_at, finished_at) VALUES ('draft', ?, ?, 'done', ?, ?, ?)").run(thread.id, draft, '{"model":"m","max_tokens":8000}', created, created);
  db.query('UPDATE threads SET selected_draft_id = ? WHERE id = ?').run(draft, thread.id);
  expect(workbenchState(db, LOCAL_OWNER_ID, storyId)!.draft!.empty).toEqual({ limit: 8000 });
  expect(clearOldRequests(db)).toBe(1);
  expect(workbenchState(db, LOCAL_OWNER_ID, storyId)!.draft!.empty).toEqual({ limit: 8000 });
});

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

test('starting a run clears old request bodies, but only once an hour per database', async () => {
  const m = startMockOpenAI({ chat: () => ({ stream: [{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }, '[DONE]'] }) });
  stops.push(() => m.stop());
  const conn: Conn = { name: 'mock', baseUrl: m.url, apiKey: null, timeoutMs: 5000, extraHeaders: {} };
  const db = (testDbRef = testDb());
  const threadId = threadOf(db);
  const oldDate = (days: number) => new Date(Date.now() - days * DAY).toISOString().slice(0, 19).replace('T', ' ');
  const first = Number(db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json, created_at) VALUES ('draft', ?, 1, 'done', '{\"max_tokens\":4}', ?)").run(threadId, oldDate(9)).lastInsertRowid);
  const run = async () => {
    const messageId = Number(db.query("INSERT INTO messages (thread_id, role) VALUES (?, 'assistant')").run(threadId).lastInsertRowid);
    const id = startGeneration(db, { scope: { threadId }, target: { kind: 'brainstorm', messageId } as ChatTarget, conn, params: { model: 'm', messages: [{ role: 'user', content: 'hi' }], temperature: 1, maxTokens: 50, reasoningEffort: 'off' } });
    await new Promise<void>((resolve) => subscribe(db, id, { onDelta() {}, onEnd: () => resolve() }));
  };
  await run();
  expect(JSON.parse(body(first))).toEqual({ cleared: true, max_tokens: 4 });
  const second = Number(db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json, created_at) VALUES ('draft', ?, 1, 'done', '{\"max_tokens\":5}', ?)").run(threadId, oldDate(9)).lastInsertRowid);
  await run();
  expect(body(second)).toBe('{"max_tokens":5}');
});

test('opening a database with more than 2 MB of free pages vacuums it so the file shrinks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oq-vacuum-'));
  try {
    const path = join(dir, 'a.db');
    const db = openDb(path);
    const big = JSON.stringify({ max_tokens: 1, pad: 'x'.repeat(100_000) });
    for (let i = 0; i < 60; i++) add(db, 'done', 10, big);
    db.run('PRAGMA wal_checkpoint(TRUNCATE)');
    const before = statSync(path).size;
    tidyOnOpen(db, NOW);
    db.run('PRAGMA wal_checkpoint(TRUNCATE)');
    expect(before).toBeGreaterThan(5_000_000);
    expect(statSync(path).size).toBeLessThan(before / 4);
    expect(db.query('SELECT COUNT(*) AS n FROM generations').get()).toEqual({ n: 60 });
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
