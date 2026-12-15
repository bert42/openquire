import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { isHttpError } from '@sveltejs/kit';
import { loadConfig } from '../src/lib/server/config';
import { createData } from '../src/lib/server/data';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { STARTERS } from '../src/lib/server/starters/index';
import { testDb } from './helpers/db';

// pictures.ts needs Vite (import.meta.glob); the route test gets every starter's "portrait" from this stand-in.
mock.module('../src/lib/server/starters/pictures', () => ({
  starterPicture: (slug: string) => (STARTERS.some((s) => s.slug === slug) ? { mime: 'image/webp', bytes: new Uint8Array([1, 2, 3]) } : null),
}));
const { GET: starterPictureRoute } = await import('../src/routes/starters/[slug]/picture/+server');
const { actions: sheetActions } = await import('../src/routes/characters/[id]/+page.server');

// The routes reach the database through runtime(); point its process-wide slot at a test database instead.
const SLOT = Symbol.for('openquire.runtime');
const slot = globalThis as unknown as Record<symbol, unknown>;
let saved: unknown;
beforeAll(() => {
  saved = slot[SLOT];
});
afterAll(() => {
  slot[SLOT] = saved;
});

/**
 * Points runtime() at a fresh database with the given environment.
 * @param env environment variables for the facade
 */
function setup(env: Record<string, string> = {}): void {
  slot[SLOT] = { config: loadConfig({ OPENQUIRE_DB: ':memory:' }), data: createData(testDb(), env) };
}

/**
 * What a call answers or throws.
 * @param fn the call
 */
async function outcome(fn: () => unknown): Promise<unknown> {
  try {
    return await fn();
  } catch (e) {
    return e;
  }
}

test('deleting a character that is not there answers 404', async () => {
  setup();
  const e = await outcome(() => sheetActions.delete!({ params: { id: '999' }, locals: { ownerId: LOCAL_OWNER_ID } } as never));
  expect(isHttpError(e, 404)).toBe(true);
});

test("a starter's portrait is served only while that starter is offered", async () => {
  const mature = STARTERS.find((s) => s.rating === 'mature')!;
  const general = STARTERS.find((s) => s.rating === 'general')!;
  const get = (slug: string) => outcome(() => starterPictureRoute({ params: { slug } } as never));
  setup();
  expect(((await get(mature.slug)) as Response).status).toBe(200);
  setup({ OPENQUIRE_STARTERS: 'general' });
  expect(isHttpError(await get(mature.slug), 404)).toBe(true);
  expect(((await get(general.slug)) as Response).status).toBe(200);
  expect(isHttpError(await get('nobody'), 404)).toBe(true);
});
