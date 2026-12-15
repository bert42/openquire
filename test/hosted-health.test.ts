import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { isHttpError } from '@sveltejs/kit';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hosted } from '../src/lib/server/hosted/index';
import { GET } from '../src/routes/(hosted)/health/+server';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';

// The route reaches the hosted state through hosted(), which reads the environment: point it at a scratch data directory.
const STATE = Symbol.for('openquire.hosted.state');
const SWEEP = Symbol.for('openquire.hosted.idle-sweep');
const slot = globalThis as unknown as Record<symbol, unknown>;
const KEYS = ['OPENQUIRE_MODE', 'OPENQUIRE_DATA', 'OPENQUIRE_ORIGIN', 'OPENQUIRE_TRUSTED_HOPS', 'OPENQUIRE_MASTER_KEY', 'OPENQUIRE_OPERATOR', 'OPENQUIRE_OPERATOR_COUNTRY', 'OPENQUIRE_CONTACT', 'OPENQUIRE_MAIL_DIR'] as const;
const saved: Record<string, string | undefined> = {};
let savedState: unknown;
let savedSweep: unknown;
beforeAll(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  Object.assign(process.env, { OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: mkdtempSync(join(tmpdir(), 'oq-health-')), OPENQUIRE_ORIGIN: 'https://openquire.test', OPENQUIRE_TRUSTED_HOPS: '0', OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV });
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

/** Calls the route as SvelteKit would (it reads nothing from the event). */
const call = () => GET({} as Parameters<typeof GET>[0]);

test('200 ok, plain text, while the accounts database answers', async () => {
  const res = await call();
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
  expect(await res.text()).toBe('ok');
});

test('503 not ok once the accounts database is closed', async () => {
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  try {
    hosted()!.accounts.close();
    const res = await call();
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('not ok');
  } finally {
    logged.mockRestore();
  }
});

test('404 in local mode', () => {
  process.env.OPENQUIRE_MODE = 'local';
  try {
    let caught: unknown;
    try {
      call();
    } catch (e) {
      caught = e;
    }
    expect(isHttpError(caught) && caught.status).toBe(404);
  } finally {
    process.env.OPENQUIRE_MODE = 'hosted';
  }
});
