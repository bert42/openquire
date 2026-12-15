import { afterAll, beforeAll, expect, test } from 'bun:test';
import { isRedirect } from '@sveltejs/kit';
import type { Database } from 'bun:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { issueLink, redeemLink, sessionAccount } from '../src/lib/server/hosted/accounts';
import { hosted } from '../src/lib/server/hosted/index';
import { actions, load } from '../src/routes/(hosted)/auth/[token]/+page.server';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';

// The route reaches the hosted state through hosted(), which reads the environment: point it at a scratch data directory.
const STATE = Symbol.for('openquire.hosted.state');
const SWEEP = Symbol.for('openquire.hosted.idle-sweep');
const slot = globalThis as unknown as Record<symbol, unknown>;
const KEYS = ['OPENQUIRE_MODE', 'OPENQUIRE_DATA', 'OPENQUIRE_ORIGIN', 'OPENQUIRE_TRUSTED_HOPS', 'OPENQUIRE_MASTER_KEY', 'OPENQUIRE_OPERATOR', 'OPENQUIRE_OPERATOR_COUNTRY', 'OPENQUIRE_CONTACT'] as const;
const saved: Record<string, string | undefined> = {};
let savedState: unknown;
let savedSweep: unknown;
beforeAll(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  Object.assign(process.env, { OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: mkdtempSync(join(tmpdir(), 'oq-auth-')), OPENQUIRE_ORIGIN: 'https://openquire.test', OPENQUIRE_TRUSTED_HOPS: '0', OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV });
  savedState = slot[STATE];
  savedSweep = slot[SWEEP];
  delete slot[STATE];
});
afterAll(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  if (slot[SWEEP] !== savedSweep) clearInterval(slot[SWEEP] as ReturnType<typeof setInterval>);
  slot[SWEEP] = savedSweep;
  slot[STATE] = savedState;
});

/** Everything the accounts database holds about links, accounts and sessions. */
const snapshot = (db: Database) => ({
  links: db.query('SELECT * FROM sign_in_links ORDER BY token_hash').all(),
  accounts: db.query('SELECT * FROM accounts ORDER BY id').all(),
  sessions: db.query('SELECT * FROM sessions ORDER BY token_hash').all(),
});

/** Opens the link page, as a mail scanner would (or a visitor signed in as `as`). */
const open = (token: string, as: { id: string; email: string } | null = null) =>
  load({ params: { token }, locals: { ownerId: 1, account: as } } as unknown as Parameters<typeof load>[0]);

/** Presses Sign in (with this browser's current session, if any); returns where it went and the cookies it set. */
async function press(token: string, current?: string): Promise<{ to: string; cookies: string[] }> {
  const cookies: string[] = [];
  const event = {
    params: { token },
    request: new Request(`https://openquire.test/auth/${token}`, { method: 'POST' }),
    cookies: { set: (name: string) => cookies.push(name), get: (name: string) => (name === 'oq_session' ? current : undefined) },
    getClientAddress: () => '203.0.113.7',
  };
  try {
    await actions.default!(event as unknown as Parameters<NonNullable<typeof actions.default>>[0]);
  } catch (e) {
    if (isRedirect(e)) return { to: e.location, cookies };
    throw e;
  }
  throw new Error('no redirect');
}

test('opening a link changes nothing; the button signs in once', async () => {
  const h = hosted()!;
  const { token } = issueLink(h.accounts, 'mara@example.org');
  const before = snapshot(h.accounts);
  expect(await open(token)).toEqual({ email: 'mara@example.org', switchFrom: null });
  expect(await open(token)).toEqual({ email: 'mara@example.org', switchFrom: null });
  expect(await open('unknown-token')).toEqual({ email: null, switchFrom: null });
  expect(snapshot(h.accounts)).toEqual(before);
  expect(await press(token)).toEqual({ to: '/', cookies: ['oq_session'] });
  expect(snapshot(h.accounts).sessions.length).toBe(1);
  expect(await press(token)).toEqual({ to: '/signin?expired=1', cookies: [] });
  expect(await press('unknown-token')).toEqual({ to: '/signin?expired=1', cookies: [] });
  expect(await open(token)).toEqual({ email: null, switchFrom: null }); // used: the page shows the expired sentence
});

test('a link for another address says it will switch accounts, and pressing it ends the old session', async () => {
  const h = hosted()!;
  const other = redeemLink(h.accounts, issueLink(h.accounts, 'other@example.org').token)!;
  const own = { id: other.account.id, email: 'other@example.org' };
  const { token } = issueLink(h.accounts, 'ann@example.org');
  expect(await open(token, own)).toEqual({ email: 'ann@example.org', switchFrom: 'other@example.org' });
  // the same address signed in already: nothing to warn about
  const again = issueLink(h.accounts, 'other@example.org').token;
  expect(await open(again, own)).toEqual({ email: 'other@example.org', switchFrom: null });
  expect(await press(token, other.session)).toEqual({ to: '/', cookies: ['oq_session'] });
  expect(sessionAccount(h.accounts, other.session)).toBeNull();
  // a failed press keeps the session the browser had
  const kept = redeemLink(h.accounts, issueLink(h.accounts, 'kept@example.org').token)!;
  expect(await press(token, kept.session)).toEqual({ to: '/signin?expired=1', cookies: [] });
  expect(sessionAccount(h.accounts, kept.session)?.email).toBe('kept@example.org');
});

test('a new account over the network limit goes to the sign-in page with nothing made', async () => {
  const h = hosted()!;
  const group = '203.0.113.0/24';
  for (let i = 0; i < 30; i++) h.accounts.query("INSERT INTO accounts (id, email, created_at, address_group) VALUES (?, ?, ?, ?)").run(`busy${i}`, `busy${i}@example.org`, new Date().toISOString(), group);
  const { token } = issueLink(h.accounts, 'late@example.org');
  const before = snapshot(h.accounts);
  expect(await press(token)).toEqual({ to: '/signin?new-accounts=1', cookies: [] });
  expect(snapshot(h.accounts)).toEqual(before);
});
