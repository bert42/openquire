import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import type { Database } from 'bun:sqlite';
import type { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostedMode, loadConfig, type HostedModeConfig } from '../src/lib/server/config';
import { issueLink, openAccounts, redeemLink } from '../src/lib/server/hosted/accounts';
import { deleteAccount } from '../src/lib/server/hosted/delete';
import { SESSION_COOKIE } from '../src/lib/server/hosted/cookie';
import { hostedHandle } from '../src/lib/server/hosted/request';
import { userRuntime } from '../src/lib/server/hosted/runtimes';
import type { ChatParams, Conn } from '../src/lib/server/llm/client';
import { runtime, type Runtime } from '../src/lib/server/runtime';
import { stories } from '../src/lib/server/stories/repo';
import { startGeneration } from '../src/lib/server/workbench/generations';
import { load as storiesLoad } from '../src/routes/+page.server';
import { POST as abort } from '../src/routes/api/generations/[id]/abort/+server';
import { GET as stream } from '../src/routes/generations/[id]/stream/+server';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';
import { parseSse } from './helpers/sse';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';

setDefaultTimeout(20_000);

// Hosted mode for this file: a request that wrongly ran outside its user's context makes runtime() throw instead of
// opening the local database of the test process.
let savedMode: string | undefined;
beforeAll(() => {
  savedMode = process.env.OPENQUIRE_MODE;
  process.env.OPENQUIRE_MODE = 'hosted';
});
afterAll(() => {
  if (savedMode === undefined) delete process.env.OPENQUIRE_MODE;
  else process.env.OPENQUIRE_MODE = savedMode;
});

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const ORIGIN = 'https://openquire.test';
type Handle = ReturnType<typeof hostedHandle>;
type Event = Parameters<Handle>[0]['event'];
type Resolve = Parameters<Handle>[0]['resolve'];

/**
 * A hosted setup over a fresh temp data directory, with an in-memory accounts database.
 * @param conn a mock provider the outbound rule should let through (its address is on the test allow list)
 */
function setup(conn?: Conn, extra: Record<string, string> = {}): { config: HostedModeConfig; accounts: Database; handle: Handle } {
  const allow = conn ? { OPENQUIRE_TEST_ALLOW_OUTBOUND: new URL(conn.baseUrl).host } : {};
  const config = hostedMode(loadConfig({ OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: mkdtempSync(join(tmpdir(), 'oq-request-')), OPENQUIRE_ORIGIN: ORIGIN, OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV, ...allow, ...extra }));
  const accounts = openAccounts(':memory:');
  return { config, accounts, handle: hostedHandle({ config, accounts }) };
}

/** Signs an address in by link; returns the raw session token and the account id. */
function signIn(accounts: Database, email: string): { session: string; id: string } {
  const r = redeemLink(accounts, issueLink(accounts, email).token)!;
  return { session: r.session, id: r.account.id };
}

/** A SvelteKit-like request event; cookies set on it are recorded in `set`. */
function event(path: string, o: { method?: string; session?: string; accept?: string; host?: string; dataRequest?: boolean; params?: Record<string, string>; headers?: Record<string, string>; body?: BodyInit | null } = {}) {
  const method = o.method ?? 'GET';
  const headers: Record<string, string> = { host: o.host ?? 'openquire.test', accept: o.accept ?? 'text/html' };
  if (method !== 'GET' && method !== 'HEAD') headers.origin = ORIGIN;
  Object.assign(headers, o.headers);
  const url = new URL(path, ORIGIN);
  const set: { name: string; value: string; opts: Record<string, unknown> }[] = [];
  const ev = {
    request: new Request(url, { method, headers, body: o.body ?? null, ...(o.body ? { duplex: 'half' } : {}) } as RequestInit),
    url,
    params: o.params ?? {},
    locals: {} as App.Locals,
    isDataRequest: o.dataRequest ?? false,
    cookies: {
      get: (name: string) => (name === SESSION_COOKIE ? o.session : undefined),
      set: (name: string, value: string, opts: Record<string, unknown>) => set.push({ name, value, opts }),
      delete: () => {},
    },
    getClientAddress: () => '203.0.113.7',
  } as unknown as Event;
  return { ev, set };
}

/** Runs the handle; a thrown redirect or HTTP error comes back as a value. */
async function run(handle: Handle, ev: Event, resolve: Resolve): Promise<Response | { redirect: string; status: number } | { httpError: number }> {
  try {
    return await handle({ event: ev, resolve });
  } catch (e) {
    if (isRedirect(e)) return { redirect: e.location, status: e.status };
    if (isHttpError(e)) return { httpError: e.status };
    throw e;
  }
}

/**
 * The runtime of the current request context, read from the context store itself: calling runtime() outside a context
 * here would open the local database of the test process.
 */
const context = () => ((globalThis as unknown as Record<symbol, AsyncLocalStorage<Runtime>>)[Symbol.for('openquire.runtime.context')]!).getStore();

/** A resolve that must not be reached. */
const never: Resolve = () => {
  throw new Error('resolve reached');
};

const params: ChatParams = { model: 'mock-model', messages: [{ role: 'user', content: 'Write.' }], temperature: 0.7, maxTokens: 100, reasoningEffort: 'low' };
const chunk = (content: string) => ({ choices: [{ delta: { content } }] });

/** A mock provider replying with the given stream, and a Conn for it. */
function provider(reply: MockReply): Conn {
  const m = startMockOpenAI({ chat: () => reply });
  stops.push(m.stop);
  return { name: 'mock', baseUrl: m.url, apiKey: null, timeoutMs: 5000, extraHeaders: {} };
}

/** Starts a brainstorm generation in a runtime's database (a story, its thread and an empty answer first). */
function startIn(rt: Runtime, conn: Conn): number {
  const storyId = stories.create(rt.db, 1, { title: 'S', newCharacters: ['Mara'] });
  const threadId = (rt.db.query('SELECT id FROM threads WHERE story_id = ?').get(storyId) as { id: number }).id;
  const messageId = Number(rt.db.query("INSERT INTO messages (thread_id, role) VALUES (?, 'assistant')").run(threadId).lastInsertRowid);
  return startGeneration(rt.db, { scope: { threadId }, target: { kind: 'brainstorm', messageId }, conn, params });
}

test('signed out: a page GET (and its data request) goes to /signin, anything else is 401 "Sign in first."', async () => {
  const { handle } = setup();
  expect(await run(handle, event('/').ev, never)).toEqual({ redirect: '/welcome', status: 303 });
  expect(await run(handle, event('/stories/1').ev, never)).toEqual({ redirect: '/signin', status: 303 });
  expect(await run(handle, event('/stories/1', { accept: '*/*', dataRequest: true }).ev, never)).toEqual({ redirect: '/signin', status: 303 });
  for (const ev of [event('/api/activity', { accept: '*/*' }).ev, event('/stories/new?/create', { method: 'POST' }).ev, event('/', { session: 'forged' , method: 'POST'}).ev]) {
    const res = (await run(handle, ev, never)) as Response;
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await res.text()).toBe('Sign in first.');
  }
  expect(await run(handle, event('/', { session: 'forged' }).ev, never)).toEqual({ redirect: '/welcome', status: 303 });
});

test('public paths run without a runtime; the guard comes first', async () => {
  const { handle, accounts } = setup();
  const { session } = signIn(accounts, 'mara@example.org');
  for (const path of ['/signin', '/auth/some-token', '/_app/immutable/x.js']) {
    const { ev } = event(path);
    const res = (await run(handle, ev, async (e) => {
      expect(context()).toBeUndefined();
      return new Response('public ' + e.url.pathname);
    })) as Response;
    expect(await res.text()).toBe('public ' + path);
    expect(ev.locals.account).toBeNull();
  }
  // a signed-in visitor on /signin is known (the page sends them on), still without a runtime
  const { ev } = event('/signin', { session });
  await run(handle, ev, async () => {
    expect(context()).toBeUndefined();
    return new Response('ok');
  });
  expect(ev.locals.account?.email).toBe('mara@example.org');
  const wrongHost = (await run(handle, event('/signin', { host: 'evil.example' }).ev, never)) as Response;
  expect(wrongHost.status).toBe(403);
  expect(await wrongHost.text()).toBe('Forbidden: OpenQuire answers only on openquire.test.');
});

test("with a session the request resolves inside its user's runtime, across awaits and timers", async () => {
  const { handle, accounts, config } = setup();
  const a = signIn(accounts, 'a@example.org');
  const b = signIn(accounts, 'b@example.org');
  /** A resolve that awaits, yields to a timer, then reports whose database runtime() gives. */
  const slow = (ms: number): Resolve => async (e) => {
    await Bun.sleep(ms);
    await new Promise((r) => setTimeout(r, 0));
    return new Response(`${e.locals.account?.email} ${e.locals.ownerId} ${runtime().db.filename}`);
  };
  const [ra, rb] = await Promise.all([run(handle, event('/', { session: a.session }).ev, slow(30)), run(handle, event('/', { session: b.session }).ev, slow(5))]);
  expect(await (ra as Response).text()).toBe(`a@example.org 1 ${userRuntime(config, a.id, 'a@example.org', accounts).db.filename}`);
  expect(await (rb as Response).text()).toBe(`b@example.org 1 ${userRuntime(config, b.id, 'b@example.org', accounts).db.filename}`);
});

test('a page load and +server endpoints see their own user: same story id, different stories', async () => {
  const { handle, accounts, config } = setup();
  const a = signIn(accounts, 'a@example.org');
  const b = signIn(accounts, 'b@example.org');
  stories.create(userRuntime(config, a.id, 'a@example.org', accounts).db, 1, { title: "A's story", newCharacters: ['Mara'] });
  stories.create(userRuntime(config, b.id, 'b@example.org', accounts).db, 1, { title: "B's story", newCharacters: ['Mara'] });
  /** The story titles the Stories page load gives the signed-in user. */
  const titles = async (session: string) => {
    const { ev } = event('/', { session });
    const res = (await run(handle, ev, async (e) => {
      await Bun.sleep(5);
      const data = (await storiesLoad({ locals: e.locals } as Parameters<typeof storiesLoad>[0])) as { cards: { title: string }[] };
      return Response.json(data.cards.map((c) => c.title));
    })) as Response;
    return res.json();
  };
  const [ta, tb] = await Promise.all([titles(a.session), titles(b.session)]);
  expect(ta).toEqual(["A's story"]);
  expect(tb).toEqual(["B's story"]);
});

test("a generation's stream outlives its handler and stays in its user's database; another user gets 404", async () => {
  const conn = provider({ stream: [{ delayMs: 200 }, chunk('Written in A.'), '[DONE]'] });
  const { handle, accounts, config } = setup(conn);
  const a = signIn(accounts, 'a@example.org');
  const b = signIn(accounts, 'b@example.org');
  const id = startIn(userRuntime(config, a.id, 'a@example.org', accounts), conn);
  const call = (session: string, h: (ev: Event) => Response | Promise<Response>) => {
    const { ev } = event(`/generations/${id}/stream`, { session, accept: 'text/event-stream', params: { id: String(id) } });
    return run(handle, ev, async () => h(ev));
  };
  const res = (await call(a.session, (ev) => stream(ev as Parameters<typeof stream>[0]))) as Response;
  expect(res.status).toBe(200);
  // the body is read after the handler has returned, while another user's request runs
  const other = await call(b.session, (ev) => stream(ev as Parameters<typeof stream>[0]));
  expect(other).toEqual({ httpError: 404 });
  const aborted = await call(b.session, (ev) => abort(ev as Parameters<typeof abort>[0]));
  expect(aborted).toEqual({ httpError: 404 });
  const events = parseSse(await res.text());
  expect(events).toContainEqual({ event: 'delta', data: { content: 'Written in A.' } });
  expect(events.at(-1)).toEqual({ event: 'end', data: { status: 'done' } });
});

/** A resolve that answers 200 and records the account the request saw. */
function okResolve(seen: (App.Locals['account'])[] = []): Resolve {
  return async (ev) => {
    seen.push(ev.locals.account);
    return new Response('ok');
  };
}

test('a suspended account keeps its session: the account page, sign out and the download work; everything else is refused', async () => {
  const { handle, accounts } = setup();
  const a = signIn(accounts, 'a@example.org');
  accounts.query("UPDATE accounts SET status = 'suspended' WHERE id = ?").run(a.id);
  const s = a.session;
  // a page view goes to the account page
  expect(await run(handle, event('/', { session: s }).ev, never)).toEqual({ redirect: '/account', status: 303 });
  expect(await run(handle, event('/stories/1', { session: s }).ev, never)).toEqual({ redirect: '/account', status: 303 });
  expect(await run(handle, event('/stories/1', { session: s, accept: '*/*', dataRequest: true }).ev, never)).toEqual({ redirect: '/account', status: 303 });
  // anything else: 403 with the sentence
  for (const ev of [
    event('/stories/1?/saveField', { method: 'POST', session: s, accept: 'application/json' }).ev,
    event('/account?/delete', { method: 'POST', session: s, accept: 'application/json' }).ev,
    event('/generations/1/stream', { session: s, accept: 'text/event-stream', params: { id: '1' } }).ev,
    event('/api/activity', { session: s, accept: '*/*' }).ev,
  ]) {
    const res = (await run(handle, ev, never)) as Response;
    expect(res.status).toBe(403);
    expect(await res.text()).toBe('This account is suspended.');
  }
  // allowed: the account page (and its data), sign out, sign out everywhere, the download
  const seen: App.Locals['account'][] = [];
  for (const ev of [
    event('/account', { session: s }).ev,
    event('/account', { session: s, accept: '*/*', dataRequest: true }).ev,
    event('/account?/signout', { method: 'POST', session: s, accept: 'application/json' }).ev,
    event('/account?/everywhere', { method: 'POST', session: s, accept: 'application/json' }).ev,
    event('/account/download', { session: s }).ev,
  ]) {
    const res = (await run(handle, ev, okResolve(seen))) as Response;
    expect(res.status).toBe(200);
  }
  expect(seen[0]).toEqual({ id: a.id, email: 'a@example.org', suspended: true });
});

test('an active account is not suspended; the sixth download in an hour gets 429 and downloads never count against the rate', async () => {
  const { handle, accounts } = setup(undefined, { OPENQUIRE_LIMIT_REQUESTS_PER_MINUTE: '3' });
  const a = signIn(accounts, 'a@example.org');
  const b = signIn(accounts, 'b@example.org');
  const seen: App.Locals['account'][] = [];
  for (let i = 0; i < 5; i++) {
    const res = (await run(handle, event('/account/download', { session: a.session }).ev, okResolve(seen))) as Response;
    expect(res.status).toBe(200);
  }
  expect(seen[0]).toEqual({ id: a.id, email: 'a@example.org', suspended: false });
  const sixth = (await run(handle, event('/account/download', { session: a.session }).ev, never)) as Response;
  expect(sixth.status).toBe(429);
  expect(await sixth.text()).toBe('Too many downloads for now. Try again in an hour.');
  // another account has its own five
  expect(((await run(handle, event('/account/download', { session: b.session }).ev, okResolve())) as Response).status).toBe(200);
  // the five downloads did not use up the three page views a minute
  for (let i = 0; i < 3; i++) expect(((await run(handle, event('/account', { session: a.session }).ev, okResolve())) as Response).status).toBe(200);
});

test("a deleted account's cookie is sent to /signin and its directory does not come back", async () => {
  const { handle, accounts, config } = setup();
  const a = signIn(accounts, 'a@example.org');
  expect(((await run(handle, event('/', { session: a.session }).ev, okResolve())) as Response).status).toBe(200);
  const dir = join(config.hosted!.dataDir, 'users', a.id);
  expect(existsSync(dir)).toBe(true);
  deleteAccount({ config, accounts }, a.id, 'self-delete');
  expect(await run(handle, event('/stories/1', { session: a.session }).ev, never)).toEqual({ redirect: '/signin', status: 303 });
  expect(await run(handle, event('/', { session: a.session }).ev, never)).toEqual({ redirect: '/welcome', status: 303 });
  const res = (await run(handle, event('/api/activity', { session: a.session, accept: '*/*' }).ev, never)) as Response;
  expect(res.status).toBe(401);
  expect(existsSync(dir)).toBe(false);
});

test('an account deleted while its request waits for the body is not given a runtime again', async () => {
  const { handle, accounts, config } = setup();
  const a = signIn(accounts, 'a@example.org');
  let push!: (b: Uint8Array) => void;
  let end!: () => void;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      push = (b) => c.enqueue(b);
      end = () => c.close();
    },
  });
  const pending = run(handle, event('/stories/new', { method: 'POST', session: a.session, accept: 'application/json', body }).ev, never);
  await Bun.sleep(10);
  deleteAccount({ config, accounts }, a.id, 'self-delete');
  push(new TextEncoder().encode('title=x'));
  end();
  const res = (await pending) as Response;
  expect(res.status).toBe(401);
  expect(existsSync(join(config.hosted!.dataDir, 'users', a.id))).toBe(false);
});

test('a page view with a session renews the cookie: oq_session, Path=/, HttpOnly, SameSite=Lax, Secure on https', async () => {
  const { handle, accounts } = setup();
  const a = signIn(accounts, 'a@example.org');
  const { ev, set } = event('/', { session: a.session });
  await run(handle, ev, async () => new Response('ok'));
  expect(set).toEqual([{ name: 'oq_session', value: a.session, opts: { path: '/', httpOnly: true, sameSite: 'lax', secure: true, maxAge: 30 * 86_400 } }]);
  const api = event('/api/activity', { session: a.session, accept: '*/*' });
  await run(handle, api.ev, async () => new Response('ok'));
  expect(api.set).toEqual([]);
});

test('a built asset never touches the accounts database; the sign-in pages and app paths look the session up', async () => {
  const { config, accounts } = setup();
  const a = signIn(accounts, 'a@example.org');
  let calls = 0;
  /** The accounts database, counting every query made through it. */
  const counted = new Proxy(accounts, {
    get(target, prop) {
      if (prop === 'query' || prop === 'prepare' || prop === 'run' || prop === 'exec' || prop === 'transaction') calls++;
      const v = Reflect.get(target, prop, target) as unknown;
      return typeof v === 'function' ? (v as (...args: unknown[]) => unknown).bind(target) : v;
    },
  });
  const handle = hostedHandle({ config, accounts: counted });
  const ok: Resolve = async () => new Response('ok');
  for (const path of ['/_app/immutable/chunks/x.js', '/_app/version.json', '/favicon.ico']) {
    const { ev } = event(path, { session: a.session, accept: '*/*' });
    expect(await ((await run(handle, ev, ok)) as Response).text()).toBe('ok');
    expect(ev.locals.account).toBeNull();
  }
  expect(calls).toBe(0);
  for (const path of ['/signin', '/auth/some-token']) {
    const { ev } = event(path, { session: a.session });
    await run(handle, ev, ok);
    expect(ev.locals.account?.email).toBe('a@example.org');
  }
  expect(calls).toBeGreaterThan(0);
});

const GO: Resolve = async () => new Response('went through');

test('an account over its requests per minute gets 429 "Slow down a little. Try again in a minute."; others and assets are not held', async () => {
  const { handle, accounts } = setup(undefined, { OPENQUIRE_LIMIT_REQUESTS_PER_MINUTE: '3' });
  const a = signIn(accounts, 'a@example.org');
  const b = signIn(accounts, 'b@example.org');
  for (let i = 0; i < 3; i++) expect(await (await run(handle, event('/', { session: a.session }).ev, GO) as Response).text()).toBe('went through');
  const slow = (await run(handle, event('/', { session: a.session }).ev, never)) as Response;
  expect(slow.status).toBe(429);
  expect(await slow.text()).toBe('Slow down a little. Try again in a minute.');
  expect(((await run(handle, event('/stories/new?/create', { method: 'POST', session: a.session }).ev, never)) as Response).status).toBe(429);
  expect(((await run(handle, event('/', { session: b.session }).ev, GO)) as Response).status).toBe(200);
  expect(((await run(handle, event('/_app/immutable/x.js', { session: a.session }).ev, GO)) as Response).status).toBe(200);
  expect(((await run(handle, event('/signin', { session: a.session }).ev, GO)) as Response).status).toBe(200);
});

test('a body over the limit is refused with 413 before the route: by Content-Length, and when it has no length', async () => {
  const { handle, accounts } = setup(undefined, { OPENQUIRE_LIMIT_BODY_BYTES: '1048576' });
  const { session } = signIn(accounts, 'a@example.org');
  const post = (o: { headers?: Record<string, string>; body?: BodyInit | null }) => event('/stories/new?/create', { method: 'POST', session, ...o }).ev;
  const text = 'That is too much at once (1 MB at most).';
  const declared = (await run(handle, post({ headers: { 'content-length': '1048577' }, body: 'x' }), never)) as Response;
  expect(declared.status).toBe(413);
  expect(await declared.text()).toBe(text);
  // exactly at the limit passes
  expect(((await run(handle, post({ headers: { 'content-length': '1048576' }, body: 'x' }), GO)) as Response).status).toBe(200);
  // no Content-Length (a chunked body): counted as it is read
  const chunked = (n: number) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(n)); c.close(); } });
  const big = (await run(handle, post({ body: chunked(1048577) }), never)) as Response;
  expect(big.status).toBe(413);
  expect(await big.text()).toBe(text);
  const ok = (await run(handle, post({ body: chunked(1048576) }), async (e) => new Response('read ' + (await e.request.arrayBuffer()).byteLength))) as Response;
  expect(await ok.text()).toBe('read 1048576');
  // a request with no body at all is never refused
  expect(((await run(handle, event('/', { session }).ev, GO)) as Response).status).toBe(200);
});

test('local-sized defaults: 60 requests a minute and a 10 MB body are the hosted defaults', async () => {
  const { config } = setup();
  expect(config.hosted?.limits).toMatchObject({ requestsPerMinute: 60, bodyBytes: 10_485_760 });
});

test('portrait and picture GETs, streams and the activity poll are never counted; the 61st form post is refused', async () => {
  const { handle, accounts } = setup();
  const { session } = signIn(accounts, 'a@example.org');
  const get = (path: string, accept: string) => event(path, { session, accept }).ev;
  for (let i = 0; i < 100; i++) {
    expect(((await run(handle, get('/characters/1/picture', 'image/avif,image/webp,*/*'), GO)) as Response).status).toBe(200);
    expect(((await run(handle, get('/starters/mara/picture', 'image/*'), GO)) as Response).status).toBe(200);
  }
  // a long-lived stream and the poll, repeatedly
  expect(((await run(handle, get('/generations/1/stream', 'text/event-stream'), GO)) as Response).status).toBe(200);
  for (let i = 0; i < 100; i++) expect(((await run(handle, get('/api/activity', '*/*'), GO)) as Response).status).toBe(200);
  // autosaves are free too
  for (let i = 0; i < 100; i++) expect(((await run(handle, event('/api/chapters/1/autosave', { method: 'POST', session }).ev, GO)) as Response).status).toBe(200);
  // state-changing requests count: 60 pass, the 61st is refused
  for (let i = 0; i < 60; i++) expect(((await run(handle, event('/stories/new?/create', { method: 'POST', session }).ev, GO)) as Response).status).toBe(200);
  const over = (await run(handle, event('/stories/new?/create', { method: 'POST', session }).ev, never)) as Response;
  expect(over.status).toBe(429);
  expect(await over.text()).toBe('Slow down a little. Try again in a minute.');
  // while the pictures, the stream and the autosaves still go through
  expect(((await run(handle, get('/characters/1/picture', 'image/*'), GO)) as Response).status).toBe(200);
  expect(((await run(handle, event('/api/chapters/1/autosave', { method: 'POST', session }).ev, GO)) as Response).status).toBe(200);
});

test('a Content-Length that is not a whole number falls through to the counted read', async () => {
  const { handle, accounts } = setup(undefined, { OPENQUIRE_LIMIT_BODY_BYTES: '1048576' });
  const { session } = signIn(accounts, 'a@example.org');
  const chunk = (n: number) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(n)); c.close(); } });
  for (const bad of ['abc', '-5', '1e3', '12.5', '']) {
    const big = (await run(handle, event('/stories/new?/create', { method: 'POST', session, headers: { 'content-length': bad }, body: chunk(1048577) }).ev, never)) as Response;
    expect(big.status).toBe(413);
  }
  const ok = (await run(handle, event('/stories/new?/create', { method: 'POST', session, headers: { 'content-length': 'abc' }, body: chunk(10) }).ev, GO)) as Response;
  expect(ok.status).toBe(200);
});

test('without a session a body is capped at 64 KB; with one the account limit applies', async () => {
  const { handle, accounts } = setup();
  const { session } = signIn(accounts, 'a@example.org');
  const post = (o: { session?: string; length: number }) => event('/signin', { method: 'POST', session: o.session, headers: { 'content-length': String(o.length) }, body: 'x' }).ev;
  const anon = (await run(handle, post({ length: 65_537 }), never)) as Response;
  expect(anon.status).toBe(413);
  expect(await anon.text()).toBe('That is too much at once (0.1 MB at most).');
  expect(((await run(handle, post({ length: 65_536 }), GO)) as Response).status).toBe(200);
  expect(((await run(handle, event('/stories/new?/create', { method: 'POST', headers: { 'content-length': '65537' }, body: 'x' }).ev, never)) as Response).status).toBe(413);
  // a forged session is anonymous too
  expect(((await run(handle, post({ session: 'forged', length: 65_537 }), never)) as Response).status).toBe(413);
  // signed in, a body of the same size is within the account limit
  expect(((await run(handle, event('/stories/new?/create', { method: 'POST', session, headers: { 'content-length': '65537' }, body: 'x' }).ev, GO)) as Response).status).toBe(200);
  // a chunked anonymous body is counted against the cap
  const chunked = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(65_537)); c.close(); } });
  expect(((await run(handle, event('/signin', { method: 'POST', body: chunked }).ev, never)) as Response).status).toBe(413);
});

test('/health: answered by address with no session, runtime, rate count or event; only GET and HEAD', async () => {
  const { handle, accounts } = setup(undefined, { OPENQUIRE_LIMIT_REQUESTS_PER_MINUTE: '2' });
  const { session, id } = signIn(accounts, 'mara@example.org');
  const reached: string[] = [];
  const probe: Resolve = async (e) => {
    expect(context()).toBeUndefined();
    reached.push(e.request.method);
    return new Response('ok');
  };
  // a probe calls the container by address, so a foreign or missing Host is fine; a session changes nothing
  for (const o of [{ host: '10.0.0.5:3000' }, { host: 'evil.example' }, { session }, {}, { method: 'HEAD' }, { accept: '*/*' }]) {
    const { ev } = event('/health', o);
    const res = (await run(handle, ev, probe)) as Response;
    expect(res.status).toBe(200);
    expect(ev.locals.account).toBeNull();
  }
  // never counted: far more than the limit of 2 a minute, and the account's counters stay empty
  for (let i = 0; i < 10; i++) expect(((await run(handle, event('/health', { session }).ev, probe)) as Response).status).toBe(200);
  expect(accounts.query('SELECT COUNT(*) AS n FROM usage').get()).toEqual({ n: 0 });
  expect(accounts.query('SELECT COUNT(*) AS n FROM events WHERE account_id = ?').get(id)).toEqual({ n: 0 });
  expect(((await run(handle, event('/', { session }).ev, async () => new Response('page'))) as Response).status).toBe(200);
  // other methods are not allowed, whatever the Host or session
  for (const method of ['POST', 'PUT', 'DELETE']) {
    for (const o of [{ host: '10.0.0.5:3000' }, { session }]) {
      const res = (await run(handle, event('/health', { ...o, method }).ev, never)) as Response;
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('GET, HEAD');
    }
  }
  // only the exact path is exempt
  expect(((await run(handle, event('/health/x', { host: 'evil.example' }).ev, never)) as Response).status).toBe(403);
});

test('locals.blog: whether the blog has a visible post, asked for a signed-in request and for the public pages only', async () => {
  const blogDir = mkdtempSync(join(tmpdir(), 'oq-request-blog-'));
  const { accounts, handle } = setup(undefined, { OPENQUIRE_BLOG_DIR: blogDir });
  const { session } = signIn(accounts, 'reader@example.org');
  const ok: Resolve = async () => new Response('ok');
  /** locals.blog after a request to a path. */
  const blogAt = async (path: string, s?: string) => {
    const { ev } = event(path, s ? { session: s } : {});
    await run(handle, ev, ok);
    return ev.locals.blog;
  };
  expect(await blogAt('/', session)).toBe(false); // an empty blog folder
  mkdirSync(join(blogDir, 'images'));
  writeFileSync(join(blogDir, 'later.md'), '---\ntitle: Later\ndescription: d\ndate: 2999-01-01\n---\n\nx\n');
  expect(await blogAt('/', session)).toBe(false); // only a post dated ahead
  writeFileSync(join(blogDir, 'now.md'), '---\ntitle: Now\ndescription: d\ndate: 2026-01-01\n---\n\nx\n');
  expect(await blogAt('/', session)).toBe(true);
  expect(await blogAt('/settings', session)).toBe(true);
  expect(await blogAt('/welcome')).toBe(true); // signed out on a public page: its nav and footer link the blog
  expect(await blogAt('/blog/now')).toBe(true);
  expect(await blogAt('/settings')).toBe(false); // signed out elsewhere: turned away, never asked
  expect(await blogAt('/landing/workspace.png')).toBe(false); // a public file: no lookup at all
  expect(await blogAt('/health')).toBe(false);
  const plain = setup();
  const s2 = signIn(plain.accounts, 'reader@example.org').session;
  const { ev } = event('/', { session: s2 });
  await run(plain.handle, ev, ok);
  expect(ev.locals.blog).toBe(false); // no blog folder
});
