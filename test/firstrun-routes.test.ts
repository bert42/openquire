import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { isRedirect } from '@sveltejs/kit';
import { loadConfig } from '../src/lib/server/config';
import { createData, type Data } from '../src/lib/server/data';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { STARTERS } from '../src/lib/server/starters/index';
import { testDb } from './helpers/db';

// pictures.ts needs Vite (import.meta.glob); the route test gets every starter's "portrait" from this stand-in.
mock.module('../src/lib/server/starters/pictures', () => ({
  starterPicture: (slug: string) => (STARTERS.some((s) => s.slug === slug) ? { mime: 'image/webp', bytes: new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ') } : null),
}));
const { load: newStoryLoad } = await import('../src/routes/stories/new/+page.server');
const { load: charactersLoad, actions: charactersActions } = await import('../src/routes/characters/+page.server');
const { actions: newCharacterActions } = await import('../src/routes/characters/new/+page.server');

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

/** Points runtime() at a fresh database and returns its facade. */
function setup(): Data {
  const data = createData(testDb(), {});
  slot[SLOT] = { config: loadConfig({ OPENQUIRE_DB: ':memory:' }), data };
  return data;
}

const locals = { ownerId: LOCAL_OWNER_ID };

/**
 * A form action's request with the given fields.
 * @param fields the posted fields
 */
function post(fields: Record<string, string>): Request {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return new Request('http://localhost/x', { method: 'POST', body });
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

test('the New story form preselects the cast named by ?cast=, ignoring ids that are not the owner\'s', async () => {
  const data = setup();
  const mara = await data.characters.create(LOCAL_OWNER_ID, 'Mara');
  const ben = await data.characters.create(LOCAL_OWNER_ID, 'Ben');
  const load = (q: string) => newStoryLoad({ locals, url: new URL(`http://localhost/stories/new${q}`) } as never) as Promise<{ preselected: number[] }>;
  expect((await load('')).preselected).toEqual([]);
  expect((await load(`?cast=${ben}`)).preselected).toEqual([ben]);
  expect((await load(`?cast=${mara}&cast=${ben}&cast=999&cast=abc&cast=${mara}`)).preselected).toEqual([mara, ben]);
});

test('adding a starter answers with the new character, so the page can offer a story with her', async () => {
  const data = setup();
  const starter = STARTERS.find((s) => s.slug === 'chorus')!;
  const r = (await charactersActions.addStarter!({ request: post({ slug: starter.slug }), locals } as never)) as { ok: boolean; added: string; character: { id: number; name: string } };
  expect(r).toMatchObject({ ok: true });
  expect(r.added).toBe(starter.slug);
  expect(r.character.name).toBe(starter.name);
  expect((await data.characters.get(LOCAL_OWNER_ID, r.character.id))?.name).toBe(starter.name);
});

test('the Characters page carries the guide progress for its next-step strip', async () => {
  setup();
  const page = (await charactersLoad({ locals, url: new URL('http://localhost/characters') } as never)) as { guide: { steps: { key: string; done: boolean }[] } };
  expect(page.guide.steps.find((s) => s.key === 'character')?.done).toBe(false);
});

test('creating a character opens her sheet with the added confirmation', async () => {
  setup();
  const e = await outcome(() => newCharacterActions.create!({ request: post({ name: 'Iria' }), locals } as never));
  expect(isRedirect(e)).toBe(true);
  expect((e as { location: string }).location).toMatch(/^\/characters\/\d+\?added=1$/);
});
