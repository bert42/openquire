import { afterAll, beforeAll, expect, test } from 'bun:test';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import type { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostedMode, loadConfig, type Config, type HostedModeConfig } from '../src/lib/server/config';
import { issueLink, openAccounts, redeemLink } from '../src/lib/server/hosted/accounts';
import { NO_TRIAL_LINE, TRIAL_LINE, tryLine } from '../src/lib/components/hosted/landing';
import { checkLegal, fillLegal, legalHtml } from '../src/lib/server/hosted/legal';
import { SESSION_COOKIE } from '../src/lib/server/hosted/cookie';
import { hostedHandle } from '../src/lib/server/hosted/request';
import { usageOf } from '../src/lib/server/hosted/usage';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';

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

const ORIGIN = 'https://openquire.test';
const BASE = { OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: '/d', OPENQUIRE_ORIGIN: ORIGIN, OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV };
type Handle = ReturnType<typeof hostedHandle>;
type Event = Parameters<Handle>[0]['event'];
type Resolve = Parameters<Handle>[0]['resolve'];

test('config: each of the operator variables missing stops the start with its sentence', () => {
  expect(() => loadConfig({ ...BASE, OPENQUIRE_OPERATOR: ' ' })).toThrow(
    'Hosted mode needs OPENQUIRE_OPERATOR, the name of the person or company running this site (it appears in the Terms and the Privacy notice)',
  );
  expect(() => loadConfig({ ...BASE, OPENQUIRE_OPERATOR_COUNTRY: undefined })).toThrow(
    'Hosted mode needs OPENQUIRE_OPERATOR_COUNTRY, the country the operator is in (it appears in the Terms and the Privacy notice)',
  );
  expect(() => loadConfig({ ...BASE, OPENQUIRE_CONTACT: undefined })).toThrow('Hosted mode needs OPENQUIRE_CONTACT, the email address for abuse reports and privacy requests');
  expect(loadConfig(BASE).hosted!.operator).toEqual({ name: 'Test Operator', country: 'Testland' });
});

/** A hosted config whose operator is the given name. */
function configFor(name: string): Config {
  return loadConfig({ ...BASE, OPENQUIRE_OPERATOR: name });
}

test('legalHtml fills all four placeholders in both texts', () => {
  for (const which of ['terms', 'privacy'] as const) {
    const html = legalHtml(which, configFor('Test Operator'));
    expect(html).not.toContain('{{');
    expect(html).toContain('Test Operator');
    expect(html).toContain('Testland');
    expect(html).toContain(ORIGIN);
  }
  expect(legalHtml('privacy', configFor('Test Operator'))).toContain('abuse@example.org');
  expect(legalHtml('terms', configFor('Test Operator'))).toContain('abuse@example.org');
  expect(legalHtml('privacy', configFor('Test Operator'))).toContain('<table>');
});

test('an operator name with HTML or Markdown in it is shown as text', () => {
  for (const which of ['terms', 'privacy'] as const) {
    const html = legalHtml(which, configFor('<script>alert(1)</script> *x*'));
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<em>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; *x*');
  }
});

test('fillLegal throws on a placeholder with no value, and leaves braces inside a value alone', () => {
  expect(() => fillLegal('Hello {{nobody}}.', { operator: 'x' })).toThrow('{{nobody}}');
  expect(fillLegal('Run by {{operator}}.', { operator: '{{contact}}' })).toBe('<p>Run by {{contact}}.</p>\n');
  const config = configFor('Test Operator');
  expect(() => legalHtml('terms', config, () => 'A text with {{unknown}} in it.')).toThrow('unknown');
  expect(legalHtml('terms', config, () => 'By {{operator}} in {{country}}.')).toContain('By Test Operator in Testland.');
});

test('checkLegal: the bundled texts pass; a missing text or an unfilled placeholder stops it', () => {
  const config = configFor('Test Operator');
  expect(() => checkLegal(config)).not.toThrow();
  expect(() => checkLegal(config, (which) => (which === 'privacy' ? 'Fine.' : 'Oops {{nobody}}.'))).toThrow('{{nobody}}');
  expect(() => checkLegal(config, () => { throw new Error('The terms text is missing'); })).toThrow('missing');
});

test('the line under Try it depends on whether a trial is configured', () => {
  expect(tryLine(true)).toBe(TRIAL_LINE);
  expect(tryLine(false)).toBe(NO_TRIAL_LINE);
  expect(TRIAL_LINE).toBe('One brainstorm answer, one short chapter and one editor check are free. After that, bring your own API key (OpenRouter, OpenAI or any compatible provider).');
  expect(NO_TRIAL_LINE).toBe('Bring your own API key (OpenRouter, OpenAI or any compatible provider).');
});

/**
 * A hosted setup over a fresh temp data directory, with an in-memory accounts database.
 */
function setup(): { config: HostedModeConfig; accounts: Database; handle: Handle; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'oq-public-'));
  const config = hostedMode(loadConfig({ ...BASE, OPENQUIRE_DATA: dir }));
  const accounts = openAccounts(':memory:');
  return { config, accounts, handle: hostedHandle({ config, accounts }), dir };
}

/** Signs an address in by link; returns the raw session token and the account id. */
function signIn(accounts: Database, email: string): { session: string; id: string } {
  const r = redeemLink(accounts, issueLink(accounts, email).token)!;
  return { session: r.session, id: r.account.id };
}

/** A SvelteKit-like request event. */
function event(path: string, o: { method?: string; session?: string; accept?: string } = {}): Event {
  const method = o.method ?? 'GET';
  const headers: Record<string, string> = { host: 'openquire.test', accept: o.accept ?? 'text/html' };
  if (method !== 'GET' && method !== 'HEAD') headers.origin = ORIGIN;
  const url = new URL(path, ORIGIN);
  return {
    request: new Request(url, { method, headers }),
    url,
    params: {},
    locals: {} as App.Locals,
    isDataRequest: false,
    cookies: { get: (name: string) => (name === SESSION_COOKIE ? o.session : undefined), set: () => {}, delete: () => {} },
    getClientAddress: () => '203.0.113.7',
  } as unknown as Event;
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

/** A resolve that must not be reached. */
const never: Resolve = () => {
  throw new Error('resolve reached');
};

/** The runtime of the current request context, read from the context store itself (runtime() would open a database). */
const context = () => (globalThis as unknown as Record<symbol, { getStore(): unknown }>)[Symbol.for('openquire.runtime.context')]!.getStore();

test('signed out: exactly / goes to /welcome; every other page still goes to /signin and other methods answer 401', async () => {
  const { handle } = setup();
  expect(await run(handle, event('/'), never)).toEqual({ redirect: '/welcome', status: 303 });
  expect(await run(handle, event('/', { session: 'forged' }), never)).toEqual({ redirect: '/welcome', status: 303 });
  expect(await run(handle, event('/stories/1'), never)).toEqual({ redirect: '/signin', status: 303 });
  expect(await run(handle, event('/welcome/more'), never)).toEqual({ redirect: '/signin', status: 303 });
  expect(await run(handle, event('/terms/x'), never)).toEqual({ redirect: '/signin', status: 303 });
  expect(await run(handle, event('/landing'), never)).toEqual({ redirect: '/signin', status: 303 });
  expect(((await run(handle, event('/', { method: 'POST' }), never)) as Response).status).toBe(401);
  expect(((await run(handle, event('/api/activity', { accept: '*/*' }), never)) as Response).status).toBe(401);
});

test('the public pages and the landing pictures resolve without a runtime or a user directory, with no cookie, a forged one or a real one', async () => {
  const { handle, accounts, dir } = setup();
  const { session } = signIn(accounts, 'mara@example.org');
  for (const path of ['/welcome', '/terms', '/privacy', '/landing/workspace.png']) {
    for (const cookie of [undefined, 'forged', session]) {
      const ev = event(path, { session: cookie, accept: path.startsWith('/landing') ? 'image/*' : 'text/html' });
      const res = (await run(handle, ev, async (e) => {
        expect(context()).toBeUndefined();
        return new Response('public ' + e.url.pathname);
      })) as Response;
      expect(await res.text()).toBe('public ' + path);
      // the pages know who is signed in; the pictures do not look
      if (path.startsWith('/landing')) expect(ev.locals.account).toBeNull();
      else expect(ev.locals.account?.email ?? null).toBe(cookie === session ? 'mara@example.org' : null);
    }
  }
  expect(existsSync(join(dir, 'users'))).toBe(false);
});

test('a signed-out POST to /welcome gets no runtime, and a picture path takes no other method', async () => {
  const { handle, dir } = setup();
  const res = (await run(handle, event('/welcome', { method: 'POST' }), async () => {
    expect(context()).toBeUndefined();
    return new Response('no action', { status: 405 });
  })) as Response;
  expect(res.status).toBe(405);
  expect(((await run(handle, event('/landing/workspace.png', { method: 'POST' }), never)) as Response).status).toBe(401);
  expect(existsSync(join(dir, 'users'))).toBe(false);
});

test('a suspended account can read /terms and /privacy', async () => {
  const { handle, accounts } = setup();
  const a = signIn(accounts, 'a@example.org');
  accounts.query("UPDATE accounts SET status = 'suspended' WHERE id = ?").run(a.id);
  for (const path of ['/terms', '/privacy']) {
    const ev = event(path, { session: a.session });
    const res = (await run(handle, ev, async () => new Response('read'))) as Response;
    expect(await res.text()).toBe('read');
    expect(ev.locals.account?.suspended).toBe(true);
  }
});

test('100 requests to /terms with a session count neither against the rate nor in the requests counted for the day', async () => {
  const { handle, accounts } = setup();
  const a = signIn(accounts, 'a@example.org');
  for (let i = 0; i < 100; i++) {
    const res = (await run(handle, event('/terms', { session: a.session }), async () => new Response('ok'))) as Response;
    expect(res.status).toBe(200);
  }
  expect(usageOf(accounts, a.id).today.requests).toBe(0);
  expect(accounts.query("SELECT COUNT(*) AS n FROM events").get()).toEqual({ n: 0 });
});

test('the blog pages resolve like the public pages (knowing who is signed in, a suspended account too); its files, the feed and the sitemap without a session lookup', async () => {
  const { handle, accounts, dir } = setup();
  const a = signIn(accounts, 'a@example.org');
  accounts.query("UPDATE accounts SET status = 'suspended' WHERE id = ?").run(a.id);
  for (const path of ['/blog', '/blog/some-post']) {
    for (const cookie of [undefined, 'forged', a.session]) {
      const ev = event(path, { session: cookie });
      const res = (await run(handle, ev, async (e) => {
        expect(context()).toBeUndefined();
        return new Response('public ' + e.url.pathname);
      })) as Response;
      expect(await res.text()).toBe('public ' + path);
      expect(ev.locals.account?.email ?? null).toBe(cookie === a.session ? 'a@example.org' : null);
    }
  }
  for (const path of ['/blog/images/cast.png', '/blog/feed.xml', '/sitemap.xml', '/robots.txt']) {
    const ev = event(path, { session: a.session, accept: '*/*' });
    const res = (await run(handle, ev, async () => new Response('file'))) as Response;
    expect(await res.text()).toBe('file');
    expect(ev.locals.account).toBeNull();
  }
  expect(((await run(handle, event('/sitemap.xml', { method: 'POST' }), never)) as Response).status).toBe(401);
  expect(await run(handle, event('/blogs'), never)).toEqual({ redirect: '/signin', status: 303 });
  expect(existsSync(join(dir, 'users'))).toBe(false);
  expect(usageOf(accounts, a.id).today.requests).toBe(0);
});
