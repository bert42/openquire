import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostedMode, loadConfig, type HostedModeConfig } from '../src/lib/server/config';
import { issueLink, openAccounts, redeemLink } from '../src/lib/server/hosted/accounts';
import { addressGroup } from '../src/lib/server/hosted/address';
import { makeThrottle, pruneEvents, recentEvents, recordEvent } from '../src/lib/server/hosted/events';
import { SESSION_COOKIE } from '../src/lib/server/hosted/cookie';
import { BROKEN_TEXT, hostedHandle } from '../src/lib/server/hosted/request';
import { closeIdle, userRuntime } from '../src/lib/server/hosted/runtimes';
import { finishSignIn, requestLink } from '../src/lib/server/hosted/signin';
import { stories } from '../src/lib/server/stories/repo';
import { usageOf } from '../src/lib/server/hosted/usage';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';

setDefaultTimeout(20_000);

let savedMode: string | undefined;
beforeAll(() => {
  savedMode = process.env.OPENQUIRE_MODE;
  process.env.OPENQUIRE_MODE = 'hosted';
});
afterAll(() => {
  if (savedMode === undefined) delete process.env.OPENQUIRE_MODE;
  else process.env.OPENQUIRE_MODE = savedMode;
});

const ORIGIN = 'https://openquire.test';
const DAY = 86_400_000;

/** A hosted config over fresh temp directories. */
function hostedConfig(extra: Record<string, string> = {}): HostedModeConfig {
  return hostedMode(loadConfig({
    OPENQUIRE_MODE: 'hosted',
    OPENQUIRE_DATA: mkdtempSync(join(tmpdir(), 'oq-events-')),
    OPENQUIRE_ORIGIN: ORIGIN,
    OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV,
    OPENQUIRE_MAIL_DIR: mkdtempSync(join(tmpdir(), 'oq-events-mail-')),
    ...extra,
  }));
}

test('migration 3 adds the four tables (the latest migration, 4, leaves version 4)', () => {
  const db = openAccounts(':memory:');
  expect((db.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(4);
  const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);
  for (const t of ['events', 'usage', 'usage_days', 'audit']) expect(tables).toContain(t);
});

test('recordEvent and recentEvents round trip, newest first, filtered by account and kind', () => {
  const db = openAccounts(':memory:');
  const t = new Date('2026-12-14T10:00:00Z');
  recordEvent(db, { kind: 'signup', accountId: 'a', email: 'a@x.org', address: '1.2.3.4' }, t);
  recordEvent(db, { kind: 'limit', accountId: 'a', detail: 'stories' }, new Date(t.getTime() + 1000));
  recordEvent(db, { kind: 'limit', accountId: 'b', detail: 'runs' }, new Date(t.getTime() + 2000));
  const all = recentEvents(db, {}, 10);
  expect(all.map((e) => e.detail)).toEqual(['runs', 'stories', null]);
  expect(all[2]).toMatchObject({ kind: 'signup', accountId: 'a', email: 'a@x.org', address: '1.2.3.4', at: t.toISOString() });
  expect(recentEvents(db, { accountId: 'a' }, 10).map((e) => e.kind)).toEqual(['limit', 'signup']);
  expect(recentEvents(db, { kind: 'limit' }, 10).length).toBe(2);
  expect(recentEvents(db, { accountId: 'a', kind: 'limit' }, 10).map((e) => e.detail)).toEqual(['stories']);
  expect(recentEvents(db, {}, 2).length).toBe(2);
});

test('makeThrottle passes the first call per key and the next only after the interval', () => {
  let t = 1000;
  const pass = makeThrottle(60_000, () => t);
  expect(pass('a')).toBe(true);
  expect(pass('a')).toBe(false);
  expect(pass('b')).toBe(true);
  t += 59_999;
  expect(pass('a')).toBe(false);
  t += 1;
  expect(pass('a')).toBe(true);
});

test('pruneEvents removes a 91-day-old event and keeps a 89-day-old one', () => {
  const db = openAccounts(':memory:');
  const now = new Date('2026-12-14T10:00:00Z');
  recordEvent(db, { kind: 'broken', detail: 'old' }, new Date(now.getTime() - 91 * DAY));
  recordEvent(db, { kind: 'broken', detail: 'recent' }, new Date(now.getTime() - 89 * DAY));
  expect(pruneEvents(db, now)).toBe(1);
  expect(recentEvents(db, {}, 10).map((e) => e.detail)).toEqual(['recent']);
});

test('requestLink refusals record their events; an invalid address records none', async () => {
  const config = hostedConfig();
  const accounts = openAccounts(':memory:');
  const none = (() => {
    throw new Error('fetch called');
  }) as unknown as typeof fetch;
  const deps = { config, accounts, fetch: none };
  await requestLink(deps, { email: 'not an address', address: '203.0.113.7', turnstileToken: null });
  expect(recentEvents(accounts, {}, 10)).toEqual([]);
  await requestLink(deps, { email: 'x@mailinator.com', address: '203.0.113.7', turnstileToken: null });
  for (let i = 0; i < 5; i++) await requestLink({ ...deps, now: () => new Date() }, { email: 'm@example.org', address: `198.51.${i}.1`, turnstileToken: null });
  await requestLink(deps, { email: 'm@example.org', address: '192.0.2.1', turnstileToken: null });
  const ev = recentEvents(accounts, {}, 10);
  expect(ev.map((e) => [e.kind, e.detail, e.email, e.address])).toEqual([
    ['signup-refused', 'too-many-links', 'm@example.org', '192.0.2.1'],
    ['signup-refused', 'throwaway-domain', 'x@mailinator.com', '203.0.113.7'],
  ]);
  const turnstile = hostedConfig({ OPENQUIRE_TURNSTILE_SECRET: 's', OPENQUIRE_TURNSTILE_SITEKEY: 'k' });
  const accounts2 = openAccounts(':memory:');
  await requestLink({ config: turnstile, accounts: accounts2, fetch: none }, { email: 'm@example.org', address: '203.0.113.7', turnstileToken: null });
  expect(recentEvents(accounts2, {}, 10).map((e) => [e.kind, e.detail])).toEqual([['signup-refused', 'turnstile']]);
});

test('a new account records signup, an existing one signing in records none, a refused new account records its event', () => {
  const accounts = openAccounts(':memory:');
  const deps = { accounts };
  const first = finishSignIn(deps, issueLink(accounts, 'new@example.org').token, '203.0.113.5');
  expect(first.ok).toBe(true);
  const ev = recentEvents(accounts, {}, 10);
  expect(ev.length).toBe(1);
  expect(ev[0]).toMatchObject({ kind: 'signup', email: 'new@example.org', address: '203.0.113.5' });
  expect(ev[0]!.accountId).toBe(first.ok ? first.account.id : '');
  finishSignIn(deps, issueLink(accounts, 'new@example.org').token, '203.0.113.5');
  expect(recentEvents(accounts, {}, 10).length).toBe(1);
  for (let i = 0; i < 30; i++) redeemLink(accounts, issueLink(accounts, `n${i}@example.org`, new Date(), addressGroup('198.51.100.1')).token, new Date(), addressGroup('198.51.100.1'));
  const refused = finishSignIn(deps, issueLink(accounts, 'late@example.org').token, '198.51.100.9');
  expect(refused).toEqual({ ok: false, reason: 'new-accounts' });
  expect(recentEvents(accounts, { kind: 'signup-refused' }, 10).map((e) => [e.detail, e.email, e.address])).toEqual([['too-many-new-accounts', 'late@example.org', '198.51.100.9']]);
});

/** A SvelteKit-like request event for the handle. */
function event(path: string, session: string, method = 'GET', accept = 'text/html', dataRequest = false) {
  const url = new URL(path, ORIGIN);
  const headers: Record<string, string> = { host: 'openquire.test', accept };
  if (method !== 'GET') headers.origin = ORIGIN;
  return {
    request: new Request(url, { method, headers }),
    url,
    params: {},
    locals: {} as App.Locals,
    isDataRequest: dataRequest,
    cookies: { get: (n: string) => (n === SESSION_COOKIE ? session : undefined), set: () => {}, delete: () => {} },
    getClientAddress: () => '203.0.113.7',
  } as unknown as Parameters<ReturnType<typeof hostedHandle>>[0]['event'];
}

const ok = (() => new Response('ok')) as unknown as Parameters<ReturnType<typeof hostedHandle>>[0]['resolve'];

/** A hosted setup with one signed-in account. */
function withAccount(extra: Record<string, string> = {}): { config: HostedModeConfig; accounts: Database; handle: ReturnType<typeof hostedHandle>; session: string; id: string } {
  const config = hostedConfig(extra);
  const accounts = openAccounts(':memory:');
  const r = redeemLink(accounts, issueLink(accounts, 'mara@example.org').token)!;
  return { config, accounts, handle: hostedHandle({ config, accounts }), session: r.session, id: r.account.id };
}

test('the 61st counted request records one rate-limit event however many follow; counted requests raise today\'s requests', async () => {
  const { accounts, handle, session, id } = withAccount();
  for (let i = 0; i < 60; i++) expect((await handle({ event: event('/', session), resolve: ok }) as Response).status).toBe(200);
  expect(recentEvents(accounts, { kind: 'rate-limit' }, 10)).toEqual([]);
  for (let i = 0; i < 5; i++) expect((await handle({ event: event('/', session), resolve: ok }) as Response).status).toBe(429);
  const ev = recentEvents(accounts, { kind: 'rate-limit' }, 10);
  expect(ev.length).toBe(1);
  expect(ev[0]!.accountId).toBe(id);
  expect(usageOf(accounts, id).today.requests).toBe(60);
});

test('free requests (a stream, an autosave) are not counted', async () => {
  const { accounts, handle, session, id } = withAccount();
  const resolve = ok;
  await handle({ event: event('/generations/1/stream', session, 'GET', 'text/event-stream'), resolve });
  expect(usageOf(accounts, id).today.requests).toBe(0);
  await handle({ event: event('/api/stories/1/autosave', session, 'POST', '*/*'), resolve });
  expect(usageOf(accounts, id).today.requests).toBe(0);
});

test('a POST refreshes usage, at most once a minute; a plain page view does not', async () => {
  const { accounts, handle, session, id } = withAccount();
  await handle({ event: event('/', session), resolve: ok });
  expect(usageOf(accounts, id).usage).toBeNull();
  await handle({ event: event('/stories/new', session, 'POST'), resolve: ok });
  const first = usageOf(accounts, id).usage;
  expect(first).toMatchObject({ accountId: id, stories: 0, chapters: 0, characters: 0 });
  expect(first!.bytes).toBeGreaterThan(0);
  accounts.query('UPDATE usage SET stories = 99').run();
  await handle({ event: event('/stories/new', session, 'POST'), resolve: ok });
  expect(usageOf(accounts, id).usage!.stories).toBe(99);
});

test('a user directory that is not a database answers 503 with the sentence and records one broken event', async () => {
  const { config, accounts, handle, session, id } = withAccount();
  const dir = join(config.hosted!.dataDir, 'users', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'openquire.db'), 'this is not a database, '.repeat(100));
  const before = readdirSync(dir).sort();
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  try {
    const page = (await handle({ event: event('/', session), resolve: ok })) as Response;
    expect(page.status).toBe(503);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(await page.text()).toContain(BROKEN_TEXT);
    const data = (await handle({ event: event('/__data.json', session, 'GET', '*/*', true), resolve: ok })) as Response;
    expect(data.status).toBe(503);
    expect(data.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    const wrongAccept = (await handle({ event: event('/api/x', session, 'POST', 'text/html'), resolve: ok })) as Response;
    expect(wrongAccept.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    const post = (await handle({ event: event('/stories/new', session, 'POST'), resolve: ok })) as Response;
    expect(post.status).toBe(503);
    expect(post.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await post.text()).toBe(BROKEN_TEXT);
  } finally {
    logged.mockRestore();
  }
  const ev = recentEvents(accounts, { kind: 'broken' }, 10);
  expect(ev.length).toBe(1);
  expect(ev[0]!.accountId).toBe(id);
  expect(ev[0]!.detail!.length).toBeGreaterThan(0);
  expect(ev[0]!.detail!.length).toBeLessThanOrEqual(200);
  expect(readdirSync(dir).sort()).toEqual(before);
});

test('limit events: one per kind per account per minute; the run count and the usage refresh on close idle', () => {
  const config = hostedConfig({ OPENQUIRE_LIMIT_STORIES: '1' });
  const accounts = openAccounts(':memory:');
  const id = redeemLink(accounts, issueLink(accounts, 'lim@example.org').token)!.account.id;
  const rt = userRuntime(config, id, 'lim@example.org', accounts);
  const make = () => stories.create(rt.db, 1, { title: 'S' });
  make();
  for (let i = 0; i < 3; i++) expect(make).toThrow();
  const ev = recentEvents(accounts, { accountId: id, kind: 'limit' }, 10);
  expect(ev.map((e) => e.detail)).toEqual(['stories']);
  expect(closeIdle(new Date(Date.now() + 16 * 60_000))).toBeGreaterThanOrEqual(1);
  expect(usageOf(accounts, id).usage).toMatchObject({ stories: 1 });
});

test('a deleted account does not break the bookkeeping of a run or a refusal', () => {
  const config = hostedConfig({ OPENQUIRE_LIMIT_STORIES: '1' });
  const accounts = openAccounts(':memory:');
  const id = redeemLink(accounts, issueLink(accounts, 'gone@example.org').token)!.account.id;
  const rt = userRuntime(config, id, 'gone@example.org', accounts);
  accounts.query('DELETE FROM accounts WHERE id = ?').run(id);
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  try {
    stories.create(rt.db, 1, { title: 'S' });
    expect(() => stories.create(rt.db, 1, { title: 'T' })).toThrow('limit');
    expect(closeIdle(new Date(Date.now() + 16 * 60_000))).toBeGreaterThanOrEqual(1);
  } finally {
    logged.mockRestore();
  }
});

test('loadConfig reads OPENQUIRE_CONTACT: an address when set, unset or a value without @ stops the start', () => {
  expect(hostedConfig().hosted!.contact).toBe('abuse@example.org');
  expect(() => hostedConfig({ OPENQUIRE_CONTACT: '' })).toThrow('Hosted mode needs OPENQUIRE_CONTACT');
  expect(hostedConfig({ OPENQUIRE_CONTACT: ' help@example.org ' }).hosted!.contact).toBe('help@example.org');
  expect(() => hostedConfig({ OPENQUIRE_CONTACT: 'nobody' })).toThrow('OPENQUIRE_CONTACT');
});

test('a brand-new user whose open fails leaves no users/<id> directory; the next try is the same', () => {
  const config = hostedConfig();
  const accounts = openAccounts(':memory:');
  const id = redeemLink(accounts, issueLink(accounts, 'new@example.org').token)!.account.id;
  const bad = { ...config, hosted: { ...config.hosted!, masterKey: new Uint8Array(5) } };
  const dir = join(config.hosted!.dataDir, 'users', id);
  expect(() => userRuntime(bad, id, 'new@example.org', accounts)).toThrow();
  expect(existsSync(dir)).toBe(false);
  expect(existsSync(join(config.hosted!.dataDir, 'users'))).toBe(true);
  userRuntime(config, id, 'new@example.org', accounts);
  expect(existsSync(join(dir, 'openquire.db'))).toBe(true);
});

test('signup-refused events: one per address group and detail per minute; the signup event is not throttled', async () => {
  const config = hostedConfig();
  const accounts = openAccounts(':memory:');
  const none = (() => {
    throw new Error('fetch called');
  }) as unknown as typeof fetch;
  for (let i = 0; i < 5; i++) await requestLink({ config, accounts, fetch: none }, { email: `x${i}@mailinator.com`, address: `203.0.113.${i + 1}`, turnstileToken: null });
  expect(recentEvents(accounts, { kind: 'signup-refused' }, 10).length).toBe(1);
  await requestLink({ config, accounts, fetch: none }, { email: 'y@mailinator.com', address: '198.51.100.1', turnstileToken: null });
  expect(recentEvents(accounts, { kind: 'signup-refused' }, 10).length).toBe(2);
  for (let i = 0; i < 3; i++) finishSignIn({ accounts }, issueLink(accounts, `s${i}@example.org`).token, '203.0.113.5');
  expect(recentEvents(accounts, { kind: 'signup' }, 10).length).toBe(3);
});

test('a failing event write never changes a refusal or a sign-in', async () => {
  const config = hostedConfig();
  const accounts = openAccounts(':memory:');
  accounts.exec('DROP TABLE events');
  const none = (() => {
    throw new Error('fetch called');
  }) as unknown as typeof fetch;
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(await requestLink({ config, accounts, fetch: none }, { email: 'x@mailinator.com', address: '203.0.113.7', turnstileToken: null })).toEqual({
      ok: false,
      error: 'That email provider is not accepted here. Use a lasting address.',
    });
    const done = finishSignIn({ accounts }, issueLink(accounts, 'fine@example.org').token, '203.0.113.9');
    expect(done.ok).toBe(true);
    expect(accounts.query('SELECT COUNT(*) AS n FROM accounts').get()).toEqual({ n: 1 });
  } finally {
    logged.mockRestore();
  }
});

test('the usage-refresh throttle slot is kept only when the refresh worked', async () => {
  const { accounts, handle, session, id } = withAccount();
  accounts.exec('ALTER TABLE usage RENAME TO usage_off');
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  try {
    await handle({ event: event('/stories/new', session, 'POST'), resolve: ok });
  } finally {
    logged.mockRestore();
  }
  accounts.exec('ALTER TABLE usage_off RENAME TO usage');
  await handle({ event: event('/stories/new', session, 'POST'), resolve: ok });
  expect(usageOf(accounts, id).usage).not.toBeNull();
});

test('signup-refused: 200 refusals from 200 IPv6 /64s inside one /48 write one row', async () => {
  const config = hostedConfig();
  const accounts = openAccounts(':memory:');
  const none = (() => {
    throw new Error('fetch called');
  }) as unknown as typeof fetch;
  for (let i = 0; i < 200; i++) await requestLink({ config, accounts, fetch: none }, { email: `x${i}@mailinator.com`, address: `2001:db8:1:${i.toString(16)}::1`, turnstileToken: null });
  expect(recentEvents(accounts, { kind: 'signup-refused' }, 500).length).toBe(1);
});

test('signup-refused: refusals from 100 different /24s in one minute write at most 60 rows', async () => {
  const config = hostedConfig();
  const accounts = openAccounts(':memory:');
  const none = (() => {
    throw new Error('fetch called');
  }) as unknown as typeof fetch;
  // a minute of its own, so no other test's refusals count against it
  const minute = new Date('2099-01-01T00:00:10Z');
  for (let i = 0; i < 100; i++) await requestLink({ config, accounts, fetch: none, now: () => minute }, { email: `x${i}@mailinator.com`, address: `198.${i}.7.1`, turnstileToken: null });
  const n = recentEvents(accounts, { kind: 'signup-refused' }, 500).length;
  expect(n).toBeGreaterThan(0);
  expect(n).toBeLessThanOrEqual(60);
});
