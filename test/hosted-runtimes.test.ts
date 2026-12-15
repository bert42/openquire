import { openAccounts } from '../src/lib/server/hosted/accounts';
import { afterAll, afterEach, expect, setDefaultTimeout, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadConfig, type Config } from '../src/lib/server/config';
import type { ChatParams, Conn } from '../src/lib/server/llm/client';
import { closeIdle, directoryBytes, hasLiveWork, IDLE_SWEEP_MS, startIdleSweep, userRuntime } from '../src/lib/server/hosted/runtimes';
import { abortGeneration, isRunning, runtime, withRuntime } from '../src/lib/server/runtime';
import { stories } from '../src/lib/server/stories/repo';
import { getGeneration, startGeneration } from '../src/lib/server/workbench/generations';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';
import { closeAccounts } from './helpers/close-accounts';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';

const accounts = openAccounts(':memory:');
afterAll(() => closeAccounts(accounts));

setDefaultTimeout(20_000);

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const ROOT = join(import.meta.dir, '..');
const MIN = 60_000;
const params: ChatParams = { model: 'mock-model', messages: [{ role: 'user', content: 'Write.' }], temperature: 0.7, maxTokens: 100, reasoningEffort: 'low' };
const chunk = (content: string) => ({ choices: [{ delta: { content } }] });

/**
 * A hosted config over a fresh temp data directory.
 * @param conn a mock provider the outbound rule should let through (its address is on the test allow list)
 */
function hostedConfig(conn?: Conn): Config {
  const dataDir = mkdtempSync(join(tmpdir(), 'oq-runtimes-'));
  const allow = conn ? { OPENQUIRE_TEST_ALLOW_OUTBOUND: new URL(conn.baseUrl).host } : {};
  return loadConfig({ OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: dataDir, OPENQUIRE_ORIGIN: 'https://openquire.test', OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV, ...allow });
}

/** A fresh valid user id: 20 characters of a-z0-9. */
function newId(): string {
  let id = '';
  while (id.length < 20) id += Math.random().toString(36).slice(2);
  return id.slice(0, 20);
}

/** A mock provider replying with the given stream, and a Conn for it. */
function provider(reply: MockReply): Conn {
  const m = startMockOpenAI({ chat: () => reply });
  stops.push(m.stop);
  return { name: 'mock', baseUrl: m.url, apiKey: null, timeoutMs: 5000, extraHeaders: {} };
}

/** A story with its thread and an empty assistant message to stream into, in the given database. */
function storyWithAnswer(db: Database, title: string) {
  const storyId = stories.create(db, 1, { title, newCharacters: ['Mara'] });
  const threadId = (db.query('SELECT id FROM threads WHERE story_id = ?').get(storyId) as { id: number }).id;
  const messageId = Number(db.query("INSERT INTO messages (thread_id, role) VALUES (?, 'assistant')").run(threadId).lastInsertRowid);
  return { storyId, threadId, messageId };
}

/** Waits until the generation's row has left pending and streaming. */
async function ended(db: Database, id: number): Promise<string> {
  for (let i = 0; i < 400; i++) {
    const status = getGeneration(db, id)!.status;
    if (status !== 'pending' && status !== 'streaming') return status;
    await Bun.sleep(25);
  }
  throw new Error('the generation did not end');
}

/** Runs a snippet in a fresh bun process with the given environment; returns its printed line. */
async function inProcess(code: string, env: Record<string, string>): Promise<string> {
  const base: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: tmpdir() };
  const proc = Bun.spawn(['bun', '-e', code], { cwd: ROOT, env: { ...base, ...env }, stdout: 'pipe', stderr: 'pipe' });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return out.trim();
}

test('two users have their own database files, each starting at story id 1', async () => {
  const config = hostedConfig();
  const [ida, idb] = [newId(), newId()];
  const a = userRuntime(config, ida, 'u@example.org', accounts);
  const b = userRuntime(config, idb, 'u@example.org', accounts);
  expect(a.db.filename).toBe(join(config.hosted!.dataDir, 'users', ida, 'openquire.db'));
  expect(b.db.filename).toBe(join(config.hosted!.dataDir, 'users', idb, 'openquire.db'));
  expect(existsSync(a.db.filename)).toBe(true);
  expect(stories.create(a.db, 1, { title: 'Only A', newCharacters: ['Mara'] })).toBe(1);
  expect(stories.create(b.db, 1, { title: 'Only B', newCharacters: ['Mara'] })).toBe(1);
  expect((await a.data.stories.list(1)).map((s) => s.title)).toEqual(['Only A']);
  expect((await b.data.stories.list(1)).map((s) => s.title)).toEqual(['Only B']);
  expect(userRuntime(config, ida, 'u@example.org', accounts)).toBe(a);
  expect(a.config).toBe(config);
});

test('withRuntime contexts interleaved across awaits each see their own runtime', async () => {
  const config = hostedConfig();
  const a = userRuntime(config, newId(), 'u@example.org', accounts);
  const b = userRuntime(config, newId(), 'u@example.org', accounts);
  const seen: string[] = [];
  const name = () => (runtime() === a ? 'a' : runtime() === b ? 'b' : '?');
  await Promise.all([
    withRuntime(a, async () => {
      seen.push(`a1:${name()}`);
      await Bun.sleep(20);
      seen.push(`a2:${name()}`);
      await Bun.sleep(20);
      seen.push(`a3:${name()}`);
    }),
    withRuntime(b, async () => {
      seen.push(`b1:${name()}`);
      await Bun.sleep(10);
      seen.push(`b2:${name()}`);
      await Bun.sleep(25);
      seen.push(`b3:${name()}`);
    }),
  ]);
  expect(seen.sort()).toEqual(['a1:a', 'a2:a', 'a3:a', 'b1:b', 'b2:b', 'b3:b']);
  expect(withRuntime(b, () => runtime().db)).toBe(b.db);
});

test("a generation started under A finishes into A's database while the test waits under B", async () => {
  const conn = provider({ stream: [{ delayMs: 300 }, chunk('Written in A.'), '[DONE]'] });
  const config = hostedConfig(conn);
  const a = userRuntime(config, newId(), 'u@example.org', accounts);
  const b = userRuntime(config, newId(), 'u@example.org', accounts);
  const inA = storyWithAnswer(a.db, 'A');
  const inB = storyWithAnswer(b.db, 'B');
  expect(inB).toEqual(inA); // the same ids in both files
  const id = withRuntime(a, () =>
    startGeneration(runtime().db, { scope: { threadId: inA.threadId }, target: { kind: 'brainstorm', messageId: inA.messageId }, conn, params }),
  );
  expect(withRuntime(a, () => isRunning(id))).toBe(true);
  expect(hasLiveWork(a)).toBe(true);
  expect(hasLiveWork(b)).toBe(false);
  const status = await withRuntime(b, async () => {
    expect(isRunning(id)).toBe(false);
    abortGeneration(id); // B cannot stop A's run by its id
    const s = await ended(a.db, id);
    expect(runtime()).toBe(b);
    return s;
  });
  expect(status).toBe('done');
  const content = (db: Database) => (db.query('SELECT content FROM messages WHERE id = ?').get(inA.messageId) as { content: string | null }).content;
  expect(content(a.db)).toBe('Written in A.');
  expect(content(b.db) ?? '').toBe('');
  expect(getGeneration(b.db, id)).toBeNull();
  expect(hasLiveWork(a)).toBe(false);
});

test('runtime() outside a context throws in hosted mode and works in local mode', async () => {
  const code = `import { runtime } from './src/lib/server/runtime';
try { console.log('ok ' + typeof runtime().data.stories.list); } catch (e) { console.log('threw ' + e.message); }`;
  const dataDir = mkdtempSync(join(tmpdir(), 'oq-runtimes-'));
  expect(await inProcess(code, { OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: dataDir, OPENQUIRE_ORIGIN: 'https://openquire.test', OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV })).toBe(
    'threw No signed-in user for this request',
  );
  expect(await inProcess(code, { OPENQUIRE_DB: ':memory:' })).toBe('ok function');
});

test('closeIdle closes idle runtimes, keeps one with a live run, and a closed user reopens with their data', async () => {
  const conn = provider({ hang: true });
  const later = () => new Date(Date.now() + 16 * MIN);
  closeIdle(later()); // runtimes of earlier tests
  const config = hostedConfig(conn);
  const idleId = newId();
  const idle = userRuntime(config, idleId, 'u@example.org', accounts);
  stories.create(idle.db, 1, { title: 'Kept on disk', newCharacters: ['Mara'] });
  const busy = userRuntime(config, newId(), 'u@example.org', accounts);
  const t = storyWithAnswer(busy.db, 'Busy');
  const id = withRuntime(busy, () => startGeneration(runtime().db, { scope: { threadId: t.threadId }, target: { kind: 'brainstorm', messageId: t.messageId }, conn, params }));
  expect(closeIdle(new Date(Date.now() + 14 * MIN))).toBe(0); // not idle long enough
  expect(closeIdle(later())).toBe(1);
  expect(() => idle.db.query('SELECT 1').get()).toThrow();
  expect(busy.db.query('SELECT 1 AS one').get()).toEqual({ one: 1 });
  const reopened = userRuntime(config, idleId, 'u@example.org', accounts);
  expect(reopened).not.toBe(idle);
  expect((await reopened.data.stories.list(1)).map((s) => s.title)).toEqual(['Kept on disk']);
  withRuntime(busy, () => abortGeneration(id));
  expect(await ended(busy.db, id)).toBe('aborted');
  expect(hasLiveWork(busy)).toBe(false);
  expect(closeIdle(later())).toBe(2);
});

test('a user id that is not 20 characters of a-z0-9 is refused', () => {
  const config = hostedConfig();
  const before = readdirSync(config.hosted!.dataDir);
  for (const bad of ['', '../../../../etc/passwd', 'abcdefghij012345678', 'abcdefghij01234567890', 'ABCDEFGHIJ0123456789', 'abcdefghij/123456789', '..abcdefghij01234567', 'abcdefghij012345678\n']) {
    expect(() => userRuntime(config, bad, 'u@example.org', accounts)).toThrow();
  }
  expect(readdirSync(config.hosted!.dataDir)).toEqual(before);
});

test('a database that fails after it was opened is closed again, and the next call opens it afresh', () => {
  const config = hostedConfig();
  const id = newId();
  const first = userRuntime(config, id, 'u@example.org', accounts);
  const t = storyWithAnswer(first.db, 'Left running');
  first.db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES ('brainstorm', ?, ?, 'streaming', '{}')").run(t.threadId, t.messageId);
  first.db.exec("CREATE TRIGGER no_interrupt BEFORE UPDATE ON generations BEGIN SELECT RAISE(ABORT, 'cannot mark'); END");
  closeIdle(new Date(Date.now() + 16 * MIN));
  const close = spyOn(Database.prototype, 'close');
  try {
    expect(() => userRuntime(config, id, 'u@example.org', accounts)).toThrow('cannot mark');
    expect(close).toHaveBeenCalledTimes(1);
    expect((close.mock.contexts[0] as unknown as Database).filename).toBe(first.db.filename);
    expect(() => userRuntime(config, id, 'u@example.org', accounts)).toThrow('cannot mark'); // not cached half-made
    expect(close).toHaveBeenCalledTimes(2);
  } finally {
    close.mockRestore();
  }
  const fix = new Database(first.db.filename);
  fix.exec('DROP TRIGGER no_interrupt');
  fix.close();
  const again = userRuntime(config, id, 'u@example.org', accounts);
  expect(again).not.toBe(first);
  expect((again.db.query("SELECT status FROM generations").get() as { status: string }).status).toBe('error');
});

test('the idle sweep starts once per process, runs every minute and does not keep the process alive', async () => {
  const KEY = Symbol.for('openquire.hosted.idle-sweep');
  const slot = globalThis as unknown as Record<symbol, ReturnType<typeof setInterval> | undefined>;
  if (slot[KEY]) clearInterval(slot[KEY]);
  delete slot[KEY];
  const every = spyOn(globalThis, 'setInterval');
  try {
    const timer = startIdleSweep();
    expect(startIdleSweep()).toBe(timer);
    // a second copy of the module, as Vite can load one, shares the same timer
    const copy = '../src/lib/server/hosted/runtimes.ts?second-copy';
    const again = (await import(copy)) as typeof import('../src/lib/server/hosted/runtimes');
    expect(again.startIdleSweep()).toBe(timer);
    expect(every).toHaveBeenCalledTimes(1);
    expect(every.mock.calls[0]![1]).toBe(IDLE_SWEEP_MS);
    expect(IDLE_SWEEP_MS).toBe(MIN);
    expect((timer as unknown as { hasRef(): boolean }).hasRef()).toBe(false);
  } finally {
    every.mockRestore();
    if (slot[KEY]) clearInterval(slot[KEY]);
    delete slot[KEY];
  }
});

test("a user's runtime holds the account to the configured limits, and the directory's size is what is measured", () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'oq-runtimes-'));
  const config = loadConfig({ OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: dataDir, OPENQUIRE_ORIGIN: 'https://openquire.test', OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV, OPENQUIRE_LIMIT_STORIES: '1', OPENQUIRE_LIMIT_USER_BYTES: '1000' });
  const rt = userRuntime(config, newId(), 'u@example.org', accounts);
  expect(directoryBytes(dirname(rt.db.filename))).toBeGreaterThan(1000);
  expect(() => stories.create(rt.db, 1, { title: 'One' })).toThrow('Your account is full (0.0 MB)');
  const roomy = userRuntime(loadConfig({ OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: dataDir, OPENQUIRE_ORIGIN: 'https://openquire.test', OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV, OPENQUIRE_LIMIT_STORIES: '1' }), newId(), 'u@example.org', accounts);
  stories.create(roomy.db, 1, { title: 'One' });
  expect(() => stories.create(roomy.db, 1, { title: 'Two' })).toThrow('You have reached the limit of 1 stories. Delete one to make room.');
});
