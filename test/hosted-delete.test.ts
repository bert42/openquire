import { afterEach, expect, setDefaultTimeout, spyOn, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostedMode, loadConfig, type HostedModeConfig } from '../src/lib/server/config';
import { issueLink, openAccounts, redeemLink } from '../src/lib/server/hosted/accounts';
import { deleteAccount } from '../src/lib/server/hosted/delete';
import { recordEvent } from '../src/lib/server/hosted/events';
import { SESSION_COOKIE } from '../src/lib/server/hosted/cookie';
import { hostedHandle } from '../src/lib/server/hosted/request';
import { checkAccounts, removeDeleted, userRuntime } from '../src/lib/server/hosted/runtimes';
import { trialFingerprint } from '../src/lib/server/hosted/trial';
import { countRequest, refreshUsage } from '../src/lib/server/hosted/usage';
import type { ChatParams, Conn } from '../src/lib/server/llm/client';
import { stories } from '../src/lib/server/stories/repo';
import { getGeneration, isRunning, startGeneration } from '../src/lib/server/workbench/generations';
import { startMockOpenAI } from './helpers/mock-openai';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';

setDefaultTimeout(20_000);

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

/** A hosted setup over a fresh temp data directory, with an in-memory accounts database. */
function setup(allow?: string): { config: HostedModeConfig; accounts: Database } {
  const config = hostedMode(loadConfig({
    OPENQUIRE_MODE: 'hosted',
    OPENQUIRE_DATA: mkdtempSync(join(tmpdir(), 'oq-delete-')),
    OPENQUIRE_ORIGIN: 'https://openquire.test',
    OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV,
    ...(allow ? { OPENQUIRE_TEST_ALLOW_OUTBOUND: allow } : {}),
  }));
  return { config, accounts: openAccounts(':memory:') };
}

/** Signs an address in by link; returns the account id. */
function signIn(accounts: Database, email: string): string {
  return redeemLink(accounts, issueLink(accounts, email).token)!.account.id;
}

const count = (db: Database, sql: string, ...args: string[]) => (db.query(sql).get(...args) as { n: number }).n;

test('deleteAccount removes the directory, the account, its sessions, links, events and usage; trial_use stays; the audit row has no address', () => {
  const h = setup();
  const id = signIn(h.accounts, 'gone@example.org');
  const other = signIn(h.accounts, 'stays@example.org');
  const rt = userRuntime(h.config, id, 'gone@example.org', h.accounts);
  userRuntime(h.config, other, 'stays@example.org', h.accounts);
  const dir = join(h.config.hosted!.dataDir, 'users', id);
  const otherDir = join(h.config.hosted!.dataDir, 'users', other);
  refreshUsage(h.accounts, id, rt.db, dir);
  countRequest(h.accounts, id);
  recordEvent(h.accounts, { kind: 'signup', accountId: id, email: 'gone@example.org' });
  recordEvent(h.accounts, { kind: 'signup-refused', email: 'gone@example.org', detail: 'too-many-links' });
  recordEvent(h.accounts, { kind: 'signup', accountId: other, email: 'stays@example.org' });
  h.accounts.query("INSERT INTO trial_use (trial_key, kind, attempts, used_at) VALUES (?, 'brainstorm', 1, ?)").run(trialFingerprint('gone@example.org'), new Date().toISOString());
  expect(existsSync(dir)).toBe(true);

  deleteAccount(h, id, 'self-delete');

  expect(existsSync(dir)).toBe(false);
  expect(existsSync(otherDir)).toBe(true);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM accounts WHERE id = ?', id)).toBe(0);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM sessions WHERE account_id = ?', id)).toBe(0);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM sign_in_links WHERE email = ?', 'gone@example.org')).toBe(0);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM events WHERE account_id = ? OR email = ?', id, 'gone@example.org')).toBe(0);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM usage WHERE account_id = ?', id)).toBe(0);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM usage_days WHERE account_id = ?', id)).toBe(0);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM trial_use WHERE trial_key = ?', trialFingerprint('gone@example.org'))).toBe(1);
  // the other account is untouched
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM accounts WHERE id = ?', other)).toBe(1);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM events WHERE account_id = ?', other)).toBe(1);
  const audit = h.accounts.query('SELECT * FROM audit').all() as { action: string; account_id: string; reason: string | null }[];
  expect(audit).toHaveLength(1);
  expect(audit[0]).toMatchObject({ action: 'self-delete', account_id: id, reason: null });
  expect(JSON.stringify(audit)).not.toContain('gone@example.org');
});

test('deleteAccount while a generation of that user streams: the run ends, the directory stays gone, nothing reaches the process', async () => {
  const m = startMockOpenAI({ chat: () => ({ hang: true }) });
  stops.push(m.stop);
  const conn: Conn = { name: 'mock', baseUrl: m.url, apiKey: null, timeoutMs: 30_000, extraHeaders: {} };
  const h = setup(new URL(m.url).host);
  const id = signIn(h.accounts, 'busy@example.org');
  const rt = userRuntime(h.config, id, 'busy@example.org', h.accounts);
  const storyId = stories.create(rt.db, 1, { title: 'S', newCharacters: ['Mara'] });
  const threadId = (rt.db.query('SELECT id FROM threads WHERE story_id = ?').get(storyId) as { id: number }).id;
  const messageId = Number(rt.db.query("INSERT INTO messages (thread_id, role) VALUES (?, 'assistant')").run(threadId).lastInsertRowid);
  const params: ChatParams = { model: 'mock-model', messages: [{ role: 'user', content: 'Write.' }], temperature: 0.7, maxTokens: 100, reasoningEffort: 'low' };
  const genId = startGeneration(rt.db, { scope: { threadId }, target: { kind: 'brainstorm', messageId }, conn, params });
  for (let i = 0; i < 100 && m.requests.length === 0; i++) await Bun.sleep(20);
  expect(getGeneration(rt.db, genId)?.status).toBe('streaming');

  const problems: unknown[] = [];
  const onProblem = (e: unknown) => problems.push(e);
  process.on('unhandledRejection', onProblem);
  process.on('uncaughtException', onProblem);
  const logged: unknown[] = [];
  const realError = console.error;
  console.error = (...a: unknown[]) => void logged.push(a);
  try {
    deleteAccount(h, id, 'delete', 'test');
    await Bun.sleep(1500);
    expect(isRunning(rt.db, genId)).toBe(false);
    const dir = join(h.config.hosted!.dataDir, 'users', id);
    expect(existsSync(dir)).toBe(false);
    expect(readdirSync(join(h.config.hosted!.dataDir, 'users'))).toEqual([]);
  } finally {
    process.off('unhandledRejection', onProblem);
    process.off('uncaughtException', onProblem);
    console.error = realError;
  }
  expect(problems).toEqual([]);
  expect(logged).toEqual([]);
});

test('deleteAccount refuses an id that is not 20 characters of a-z0-9 and removes nothing', () => {
  const h = setup();
  const id = signIn(h.accounts, 'a@example.org');
  userRuntime(h.config, id, 'a@example.org', h.accounts);
  const outside = join(h.config.hosted!.dataDir, 'x');
  mkdirSync(outside);
  writeFileSync(join(outside, 'keep'), 'keep');
  for (const bad of ['../x', '..', '', 'ABCDEFGHIJKLMNOPQRST', `${id}/..`, `../users/${id}`]) {
    expect(() => deleteAccount(h, bad, 'delete')).toThrow();
  }
  expect(existsSync(join(outside, 'keep'))).toBe(true);
  expect(existsSync(join(h.config.hosted!.dataDir, 'users', id))).toBe(true);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM accounts')).toBe(1);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM audit')).toBe(0);
});

test('a removal that fails still deletes the account; only a .deleted- directory is left, and the sweep removes it', () => {
  const h = setup();
  const id = signIn(h.accounts, 'stuck@example.org');
  userRuntime(h.config, id, 'stuck@example.org', h.accounts);
  const users = join(h.config.hosted!.dataDir, 'users');
  const dir = join(users, id);
  // a directory whose entries cannot be removed: the rename works, the removal fails
  chmodSync(dir, 0o555);
  const logged: unknown[] = [];
  const realError = console.error;
  console.error = (...a: unknown[]) => void logged.push(a);
  let left: string[] = [];
  try {
    deleteAccount(h, id, 'delete', 'test');
    left = readdirSync(users);
  } finally {
    console.error = realError;
    for (const name of readdirSync(users)) chmodSync(join(users, name), 0o755);
  }
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM accounts WHERE id = ?', id)).toBe(0);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM audit WHERE account_id = ?', id)).toBe(1);
  expect(left).toHaveLength(1);
  expect(left[0]).toStartWith(`.deleted-${id}-`);
  expect(logged.length).toBeGreaterThan(0);

  expect(removeDeleted(h.config.hosted!.dataDir)).toBe(1);
  expect(readdirSync(users)).toEqual([]);
});

test('a transaction that fails deletes nothing: the directory, the rows and the data stay, and the account opens again', () => {
  const h = setup();
  const id = signIn(h.accounts, 'kept@example.org');
  const rt = userRuntime(h.config, id, 'kept@example.org', h.accounts);
  stories.create(rt.db, 1, { title: 'Kept' });
  recordEvent(h.accounts, { kind: 'signup', accountId: id, email: 'kept@example.org' });
  const users = join(h.config.hosted!.dataDir, 'users');
  // the audit insert fails, so the whole transaction rolls back
  h.accounts.exec('ALTER TABLE audit RENAME TO audit_off');
  try {
    expect(() => deleteAccount(h, id, 'delete', 'test')).toThrow();
  } finally {
    h.accounts.exec('ALTER TABLE audit_off RENAME TO audit');
  }
  expect(readdirSync(users)).toEqual([id]);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM accounts WHERE id = ?', id)).toBe(1);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM sessions WHERE account_id = ?', id)).toBe(1);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM events WHERE account_id = ?', id)).toBe(1);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM audit')).toBe(0);
  const again = userRuntime(h.config, id, 'kept@example.org', h.accounts);
  expect(stories.list(again.db, 1).map((s) => s.title)).toEqual(['Kept']);
});

test('a rename that fails after the rows are gone: the account is deleted, the directory stays where it was, the error is logged', () => {
  const h = setup();
  const id = signIn(h.accounts, 'orphan@example.org');
  userRuntime(h.config, id, 'orphan@example.org', h.accounts);
  const users = join(h.config.hosted!.dataDir, 'users');
  chmodSync(users, 0o555);
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  let logCalls = 0;
  try {
    deleteAccount(h, id, 'delete', 'test');
  } finally {
    chmodSync(users, 0o755);
    logCalls = logged.mock.calls.length;
    logged.mockRestore();
  }
  expect(logCalls).toBeGreaterThan(0);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM accounts WHERE id = ?', id)).toBe(0);
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM audit WHERE account_id = ?', id)).toBe(1);
  expect(readdirSync(users)).toEqual([id]);
  // never removed automatically: it is not a .deleted- directory
  expect(removeDeleted(h.config.hosted!.dataDir)).toBe(0);
  expect(readdirSync(users)).toEqual([id]);
});

test('a request arriving after the account is deleted does not create its directory', async () => {
  const h = setup();
  const signed = redeemLink(h.accounts, issueLink(h.accounts, 'late@example.org').token)!;
  const id = signed.account.id;
  userRuntime(h.config, id, 'late@example.org', h.accounts);
  deleteAccount(h, id, 'self-delete');
  const handle = hostedHandle(h);
  const url = new URL('/', 'https://openquire.test');
  const event = {
    request: new Request(url, { headers: { host: 'openquire.test', accept: 'text/html' } }),
    url,
    params: {},
    locals: {} as App.Locals,
    isDataRequest: false,
    cookies: { get: (n: string) => (n === SESSION_COOKIE ? signed.session : undefined), set: () => {}, delete: () => {} },
    getClientAddress: () => '203.0.113.7',
  } as unknown as Parameters<ReturnType<typeof hostedHandle>>[0]['event'];
  const resolve = (() => new Response('ok')) as unknown as Parameters<ReturnType<typeof hostedHandle>>[0]['resolve'];
  let answer: unknown;
  try {
    answer = await handle({ event, resolve });
  } catch (e) {
    answer = e; // a redirect to /signin
  }
  expect(answer instanceof Response && answer.status === 200).toBe(false);
  expect(existsSync(join(h.config.hosted!.dataDir, 'users', id))).toBe(false);
});

/** Starts a generation that hangs on the mock provider in an account's runtime; returns the runtime and the run id. */
async function hangingRun(h: { config: HostedModeConfig; accounts: Database }, email: string, m: ReturnType<typeof startMockOpenAI>): Promise<{ id: string; rt: ReturnType<typeof userRuntime>; genId: number }> {
  const conn: Conn = { name: 'mock', baseUrl: m.url, apiKey: null, timeoutMs: 30_000, extraHeaders: {} };
  const id = signIn(h.accounts, email);
  const rt = userRuntime(h.config, id, email, h.accounts);
  const storyId = stories.create(rt.db, 1, { title: 'S' });
  const threadId = (rt.db.query('SELECT id FROM threads WHERE story_id = ?').get(storyId) as { id: number }).id;
  const messageId = Number(rt.db.query("INSERT INTO messages (thread_id, role) VALUES (?, 'assistant')").run(threadId).lastInsertRowid);
  const params: ChatParams = { model: 'mock-model', messages: [{ role: 'user', content: 'Write.' }], temperature: 0.7, maxTokens: 100, reasoningEffort: 'low' };
  const before = m.requests.length;
  const genId = startGeneration(rt.db, { scope: { threadId }, target: { kind: 'brainstorm', messageId }, conn, params });
  for (let i = 0; i < 100 && m.requests.length === before; i++) await Bun.sleep(20);
  expect(getGeneration(rt.db, genId)?.status).toBe('streaming');
  return { id, rt, genId };
}

test('the sweep drops the runtime of an account deleted elsewhere and stops the runs of a suspended one, which stays open', async () => {
  const m = startMockOpenAI({ chat: () => ({ hang: true }) });
  stops.push(m.stop);
  const h = setup(new URL(m.url).host);
  const gone = await hangingRun(h, 'gone@example.org', m);
  const held = await hangingRun(h, 'held@example.org', m);
  // as the admin tool does it, from another process: only the rows change here
  h.accounts.query('DELETE FROM accounts WHERE id = ?').run(gone.id);
  h.accounts.query("UPDATE accounts SET status = 'suspended' WHERE id = ?").run(held.id);

  expect(checkAccounts(h.accounts)).toEqual({ dropped: 1, stopped: 1 });
  for (let i = 0; i < 100 && isRunning(held.rt.db, held.genId); i++) await Bun.sleep(20);
  expect(isRunning(gone.rt.db, gone.genId)).toBe(false);
  expect(() => gone.rt.db.query('SELECT 1').get()).toThrow();
  expect(isRunning(held.rt.db, held.genId)).toBe(false);
  expect(getGeneration(held.rt.db, held.genId)?.status).toBe('aborted');
  expect(userRuntime(h.config, held.id, 'held@example.org', h.accounts)).toBe(held.rt);
  // nothing more to do on the next sweep
  expect(checkAccounts(h.accounts)).toEqual({ dropped: 0, stopped: 0 });
});

test('deleteAccount of an account that has no directory yet deletes the rows', () => {
  const h = setup();
  const id = signIn(h.accounts, 'empty@example.org');
  deleteAccount(h, id, 'self-delete');
  expect(count(h.accounts, 'SELECT COUNT(*) n FROM accounts WHERE id = ?', id)).toBe(0);
  expect(existsSync(join(h.config.hosted!.dataDir, 'users'))).toBe(false);
});

test('removeDeleted removes only users/.deleted-* directories', () => {
  const h = setup();
  const users = join(h.config.hosted!.dataDir, 'users');
  mkdirSync(join(users, '.deleted-abcdefghij0123456789-1'), { recursive: true });
  writeFileSync(join(users, '.deleted-abcdefghij0123456789-1', 'openquire.db'), 'x');
  mkdirSync(join(users, 'abcdefghij0123456780'));
  expect(removeDeleted(h.config.hosted!.dataDir)).toBe(1);
  expect(readdirSync(users)).toEqual(['abcdefghij0123456780']);
  expect(removeDeleted(join(h.config.hosted!.dataDir, 'nowhere'))).toBe(0);
});
