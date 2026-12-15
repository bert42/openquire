import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { isActionFailure } from '@sveltejs/kit';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { issueLink, redeemLink, sessionAccount } from '../src/lib/server/hosted/accounts';
import { hosted } from '../src/lib/server/hosted/index';
import { userRuntime } from '../src/lib/server/hosted/runtimes';
import { actions } from '../src/routes/(hosted)/account/+page.server';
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
  Object.assign(process.env, { OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: mkdtempSync(join(tmpdir(), 'oq-account-')), OPENQUIRE_ORIGIN: 'https://openquire.test', OPENQUIRE_TRUSTED_HOPS: '0', OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV });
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

test('a deletion that fails shows the try-later sentence and keeps the account signed in', async () => {
  const h = hosted()!;
  const signed = redeemLink(h.accounts, issueLink(h.accounts, 'fails@example.org').token)!;
  userRuntime(h.config, signed.account.id, 'fails@example.org', h.accounts);
  const dropped: string[] = [];
  const form = new FormData();
  form.set('email', 'fails@example.org');
  const event = {
    request: new Request('https://openquire.test/account?/delete', { method: 'POST', body: form }),
    locals: { ownerId: 1, account: { id: signed.account.id, email: 'fails@example.org', suspended: false } },
    cookies: { get: () => signed.session, set: () => {}, delete: (name: string) => dropped.push(name) },
  };
  // the audit insert fails: the deletion's transaction rolls back and it throws
  h.accounts.exec('ALTER TABLE audit RENAME TO audit_off');
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  let result: unknown;
  let logCalls = 0;
  try {
    result = await actions.delete!(event as unknown as Parameters<NonNullable<typeof actions.delete>>[0]);
  } finally {
    h.accounts.exec('ALTER TABLE audit_off RENAME TO audit');
    logCalls = logged.mock.calls.length;
    logged.mockRestore();
  }
  expect(logCalls).toBeGreaterThan(0);
  expect(isActionFailure(result)).toBe(true);
  expect((result as { data: unknown }).data).toEqual({ deleteError: 'Your account could not be deleted just now. Try again later.' });
  expect(dropped).toEqual([]);
  expect(sessionAccount(h.accounts, signed.session)?.email).toBe('fails@example.org');
});
