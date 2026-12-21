import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { isHttpError } from '@sveltejs/kit';
import { loadConfig } from '../src/lib/server/config';
import { createData } from '../src/lib/server/data';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { setLimits } from '../src/lib/server/policy/limits';
import { STARTERS } from '../src/lib/server/starters/index';
import { testDb } from './helpers/db';

// pictures.ts needs Vite (import.meta.glob); the route test gets every starter's "portrait" from this stand-in.
mock.module('../src/lib/server/starters/pictures', () => ({
  starterPicture: (slug: string) => (STARTERS.some((s) => s.slug === slug) ? { mime: 'image/webp', bytes: new Uint8Array([1, 2, 3]) } : null),
}));
const { GET: starterPictureRoute } = await import('../src/routes/starters/[slug]/picture/+server');
const { actions: sheetActions, load: sheetLoad } = await import('../src/routes/characters/[id]/+page.server');
const { POST: picturePost } = await import('../src/routes/characters/[id]/picture/+server');
const { POST: galleryAdd } = await import('../src/routes/characters/[id]/gallery/+server');
const { GET: galleryGet } = await import('../src/routes/characters/[id]/gallery/[pid]/+server');
const { GET: galleryThumb } = await import('../src/routes/characters/[id]/gallery/[pid]/thumb/+server');
const { POST: galleryDelete } = await import('../src/routes/characters/[id]/gallery/[pid]/delete/+server');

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
function setup(env: Record<string, string> = {}): { data: ReturnType<typeof createData>; db: Database } {
  const db = testDb();
  const data = createData(db, env);
  slot[SLOT] = { config: loadConfig({ OPENQUIRE_DB: ':memory:' }), data };
  return { data, db };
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

const OWNER = LOCAL_OWNER_ID;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2]);
const LIMITS = { stories: 1000, chapters: 1000, characters: 1000, gallery: 30, pictureBytes: 1_000_000, userBytes: 1_000_000, runs: 1000, usedBytes: () => 0 };

/** A POST request with the given form and optional Origin header. */
function post(url: string, form: FormData, origin?: string): Request {
  return new Request(url, { method: 'POST', body: form, headers: origin ? { origin } : {} });
}

/** A gallery form with the picture file (and optional thumb). */
function galleryForm(picture: Uint8Array | null = PNG, thumb: Uint8Array | null = null): FormData {
  const form = new FormData();
  if (picture) form.append('picture', new File([Uint8Array.from(picture)], 'p.png', { type: 'image/png' }));
  if (thumb) form.append('thumb', new File([Uint8Array.from(thumb)], 't.webp', { type: 'image/webp' }));
  return form;
}

test('gallery routes: add answers an id, GETs serve the stored bytes with immutable private caching, delete answers ok', async () => {
  const { data } = setup();
  const id = await data.characters.create(OWNER, 'Mara');
  const res = (await galleryAdd({
    params: { id: String(id) },
    request: post(`http://localhost/characters/${id}/gallery`, galleryForm(PNG, WEBP)),
    locals: { ownerId: OWNER },
  } as never)) as Response;
  expect(res.status).toBe(200);
  const { id: picId } = (await res.json()) as { id: number };
  expect(picId).toBeGreaterThan(0);

  const img = (await galleryGet({ params: { id: String(id), pid: String(picId) }, locals: { ownerId: OWNER } } as never)) as Response;
  expect(img.status).toBe(200);
  expect(img.headers.get('content-type')).toBe('image/png');
  expect(img.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
  expect(img.headers.get('x-content-type-options')).toBe('nosniff');
  expect(new Uint8Array(await img.arrayBuffer())).toEqual(PNG);

  const thumb = (await galleryThumb({ params: { id: String(id), pid: String(picId) }, locals: { ownerId: OWNER } } as never)) as Response;
  expect(thumb.headers.get('content-type')).toBe('image/webp');
  expect(new Uint8Array(await thumb.arrayBuffer())).toEqual(WEBP);

  // a picture stored without a thumb (as migration 24 copies a portrait) still answers the thumb route with the picture
  const noThumb = await data.characters.addGalleryPicture(OWNER, id, PNG, null);
  const fallback = (await galleryThumb({ params: { id: String(id), pid: String(noThumb) }, locals: { ownerId: OWNER } } as never)) as Response;
  expect(fallback.headers.get('content-type')).toBe('image/png');
  expect(new Uint8Array(await fallback.arrayBuffer())).toEqual(PNG);

  const del = (await galleryDelete({
    params: { id: String(id), pid: String(picId) },
    request: post(`http://localhost/characters/${id}/gallery/${picId}/delete`, new FormData()),
    locals: { ownerId: OWNER },
  } as never)) as Response;
  expect(await del.json()).toEqual({ ok: true });
  expect(await data.characters.gallery(OWNER, id)).toMatchObject([{ id: noThumb }]);
});

test('gallery add: a missing or empty picture is 400 "Choose a picture first."', async () => {
  const { data } = setup();
  const id = await data.characters.create(OWNER, 'Mara');
  const missing = await outcome(() => galleryAdd({ params: { id: String(id) }, request: post('http://localhost/x', new FormData()), locals: { ownerId: OWNER } } as never));
  expect(isHttpError(missing, 400)).toBe(true);
  expect((missing as { body: { message: string } }).body.message).toBe('Choose a picture first.');
  const empty = new FormData();
  empty.append('picture', new File([], 'empty.png', { type: 'image/png' }));
  const blank = await outcome(() => galleryAdd({ params: { id: String(id) }, request: post('http://localhost/x', empty), locals: { ownerId: OWNER } } as never));
  expect(isHttpError(blank, 400)).toBe(true);
  expect((blank as { body: { message: string } }).body.message).toBe('Choose a picture first.');
});

test('gallery GET answers 404 for an unknown picture or another owner\'s character', async () => {
  const { data } = setup();
  const id = await data.characters.create(OWNER, 'Mara');
  const picId = await data.characters.addGalleryPicture(OWNER, id, PNG, null);
  const foreign = await data.characters.create(OWNER + 1, 'Else');
  const foreignPic = await data.characters.addGalleryPicture(OWNER + 1, foreign, PNG, null);
  expect(isHttpError(await outcome(() => galleryGet({ params: { id: String(id), pid: '999' }, locals: { ownerId: OWNER } } as never)), 404)).toBe(true);
  expect(isHttpError(await outcome(() => galleryGet({ params: { id: String(foreign), pid: String(foreignPic) }, locals: { ownerId: OWNER } } as never)), 404)).toBe(true);
  expect(isHttpError(await outcome(() => galleryThumb({ params: { id: String(id), pid: '999' }, locals: { ownerId: OWNER } } as never)), 404)).toBe(true);
  expect(((await galleryGet({ params: { id: String(id), pid: String(picId) }, locals: { ownerId: OWNER } } as never)) as Response).status).toBe(200);
});

test('a cross-site origin on the gallery add, delete or portrait POST is 403', async () => {
  const { data } = setup();
  const id = await data.characters.create(OWNER, 'Mara');
  const picId = await data.characters.addGalleryPicture(OWNER, id, PNG, null);
  const evil = 'https://evil.test';
  const add = await outcome(() => galleryAdd({ params: { id: String(id) }, request: post('http://localhost/x', galleryForm(), evil), locals: { ownerId: OWNER } } as never));
  const del = await outcome(() => galleryDelete({ params: { id: String(id), pid: String(picId) }, request: post('http://localhost/x', new FormData(), evil), locals: { ownerId: OWNER } } as never));
  const pictureForm = galleryForm();
  pictureForm.append('gallery_id', String(picId));
  const portrait = await outcome(() => picturePost({ params: { id: String(id) }, request: post('http://localhost/x', pictureForm, evil), locals: { ownerId: OWNER } } as never));
  for (const e of [add, del, portrait]) expect(isHttpError(e, 403)).toBe(true);
  expect(await data.characters.gallery(OWNER, id)).toMatchObject([{ id: picId, isPortrait: false }]);
});

test('gallery add keeps a service refusal\'s status and sentence', async () => {
  const { data, db } = setup();
  setLimits(db, { ...LIMITS, gallery: 1 });
  const id = await data.characters.create(OWNER, 'Mara');
  await data.characters.addGalleryPicture(OWNER, id, PNG, null);
  const e = await outcome(() => galleryAdd({ params: { id: String(id) }, request: post('http://localhost/x', galleryForm()), locals: { ownerId: OWNER } } as never));
  expect(isHttpError(e, 409)).toBe(true);
  expect((e as { body: { message: string } }).body.message).toBe('You have reached the limit of 1 pictures for this character. Delete one to make room.');
});

test('the portrait POST marks a gallery picture with gallery_id and refuses a gallery_id that is not a whole number', async () => {
  const { data } = setup();
  const id = await data.characters.create(OWNER, 'Mara');
  const picId = await data.characters.addGalleryPicture(OWNER, id, PNG, null);
  const form = new FormData();
  form.append('picture', new File([Uint8Array.from(PNG)], 'p.png', { type: 'image/png' }));
  form.append('gallery_id', String(picId));
  const res = (await picturePost({ params: { id: String(id) }, request: post('http://localhost/x', form), locals: { ownerId: OWNER } } as never)) as Response;
  expect(res.status).toBe(200);
  const { version } = (await res.json()) as { version: number };
  expect(version).toBeGreaterThan(0);
  expect(await data.characters.gallery(OWNER, id)).toMatchObject([{ id: picId, isPortrait: true }]);

  for (const bad of ['abc', '1.5', '-1', '0', '']) {
    const badForm = new FormData();
    badForm.append('picture', new File([Uint8Array.from(PNG)], 'p.png', { type: 'image/png' }));
    badForm.append('gallery_id', bad);
    const e = await outcome(() => picturePost({ params: { id: String(id) }, request: post('http://localhost/x', badForm), locals: { ownerId: OWNER } } as never));
    expect(isHttpError(e, 400)).toBe(true);
  }
  expect(await data.characters.gallery(OWNER, id)).toMatchObject([{ id: picId, isPortrait: true }]);
});

test('the sheet load includes the gallery', async () => {
  const { data } = setup();
  const id = await data.characters.create(OWNER, 'Mara');
  const picId = await data.characters.addGalleryPicture(OWNER, id, PNG, null);
  const loaded = (await sheetLoad({ params: { id: String(id) }, locals: { ownerId: OWNER }, url: new URL(`http://localhost/characters/${id}`) } as never)) as { gallery: { id: number; isPortrait: boolean }[] };
  expect(loaded.gallery).toMatchObject([{ id: picId, isPortrait: false }]);
});
