import { afterEach, expect, test } from 'bun:test';
import { createData } from '../src/lib/server/data';
import { UserError } from '../src/lib/server/errors';
import { characters } from '../src/lib/server/characters/repo';
import { connections } from '../src/lib/server/connections/repo';
import { DEFAULT_SCENE_STYLE, pictureSettings, PicturesNotConfiguredError } from '../src/lib/server/pictures/settings';
import { finishPictureRun } from '../src/lib/server/pictures/runs';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';
import { testDb } from './helpers/db';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const PNG_B64 = Buffer.from(PNG).toString('base64');
const LOOKS = 'Tall, grey eyes.';

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

/** A database, a character with Looks, a mock images endpoint and saved picture settings. */
function setup(images?: (body: any) => MockReply, looks = LOOKS) {
  const db = testDb();
  const data = createData(db, {});
  const characterId = characters.create(db, 1, { name: 'Ilse', looks });
  const mock = startMockOpenAI({ images: images ?? (() => ({ status: 200, json: { data: [{ b64_json: PNG_B64 }] } })) });
  stops.push(mock.stop);
  const connectionId = connections.save(db, { name: 'Pictures', baseUrl: mock.url, timeoutMs: 100 });
  pictureSettings.save(db, { connectionId, model: 'image-model', size: '1024x1024', style: 'Ink' });
  return { db, data, mock, characterId, connectionId };
}

/** Waits until a generation is no longer pending or streaming. */
async function settled(data: ReturnType<typeof createData>, id: number) {
  for (let i = 0; i < 200; i++) {
    const g = await data.generations.get(id);
    if (g && g.status !== 'pending' && g.status !== 'streaming') return g;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('the picture run did not finish');
}

test('the state names whether pictures are set up and, before a run, no draft', async () => {
  const { data, characterId } = setup();
  expect(await data.pictures.state(1, characterId)).toEqual({ configured: true, hasLooks: true, prompt: `${LOOKS}\n\nInk`, draft: null });
  await expect(data.pictures.state(2, characterId)).rejects.toBeInstanceOf(UserError);
});

test('generate needs Looks', async () => {
  const { data, characterId } = setup(undefined, '   ');
  await expect(data.pictures.generate(1, characterId)).rejects.toMatchObject({ message: 'Fill in Looks first, or expand the character' });
});

test('generate needs a connection and model', async () => {
  const { db, data, characterId } = setup();
  pictureSettings.save(db, { connectionId: null, model: null });
  await expect(data.pictures.generate(1, characterId)).rejects.toBeInstanceOf(PicturesNotConfiguredError);
  expect((await data.pictures.state(1, characterId)).configured).toBe(false);
});

test('generate sends Looks and the style and keeps a candidate without touching the picture', async () => {
  const { data, mock, characterId } = setup();
  const { draftId, generationId } = await data.pictures.generate(1, characterId);
  const gen = await settled(data, generationId);
  expect(gen.status).toBe('done');
  const sent = mock.requests.find((r) => r.path === '/v1/images/generations')!;
  expect(sent.body).toEqual({ model: 'image-model', prompt: `${LOOKS}\n\nInk`, size: '1024x1024', n: 1 });
  const state = await data.pictures.state(1, characterId);
  expect(state.draft).toMatchObject({ id: draftId, characterId, prompt: `${LOOKS}\n\nInk`, status: 'ready', generationId, mime: 'image/png', error: null });
  const candidate = await data.pictures.candidate(1, characterId);
  expect(candidate!.mime).toBe('image/png');
  expect(Array.from(candidate!.bytes)).toEqual(Array.from(PNG));
  await expect(data.pictures.candidate(2, characterId)).rejects.toBeInstanceOf(UserError);
  expect(await data.characters.picture(1, characterId)).toBe(null);
});

test('a typed prompt is sent as typed and changes neither Looks nor the style', async () => {
  const { db, data, mock, characterId } = setup();
  const { generationId } = await data.pictures.generate(1, characterId, '  A woman in a red coat, ink wash.  ');
  await settled(data, generationId);
  const sent = mock.requests.find((r) => r.path === '/v1/images/generations')!;
  expect(sent.body.prompt).toBe('A woman in a red coat, ink wash.');
  expect((await data.pictures.state(1, characterId)).draft!.prompt).toBe('A woman in a red coat, ink wash.');
  expect(characters.get(db, characterId).looks).toBe(LOOKS);
  expect(pictureSettings.get(db).style).toBe('Ink');
});

test('a typed prompt works without Looks; a blank or over-long one is refused', async () => {
  const { data, characterId } = setup(undefined, '');
  expect(await data.pictures.state(1, characterId)).toMatchObject({ hasLooks: false, prompt: '' });
  await expect(data.pictures.generate(1, characterId, '   ')).rejects.toMatchObject({ message: 'The prompt cannot be blank.' });
  await expect(data.pictures.generate(1, characterId, 'x'.repeat(4001))).rejects.toMatchObject({ message: 'A prompt can be 4000 characters at most.' });
  const { generationId } = await data.pictures.generate(1, characterId, 'x'.repeat(4000));
  expect((await settled(data, generationId)).status).toBe('done');
});

test('each candidate has its own stamp, even when the database reuses the draft id (run ids are never reused)', async () => {
  const { data, characterId } = setup((body) => ({ status: 200, json: { data: [{ b64_json: Buffer.from(new Uint8Array([...PNG, ...new TextEncoder().encode(String(body.prompt))])).toString('base64') }] } }));
  const one = await data.pictures.generate(1, characterId, 'first');
  await settled(data, one.generationId);
  const first = (await data.pictures.state(1, characterId)).draft!;
  const two = await data.pictures.generate(1, characterId, 'the second prompt');
  await settled(data, two.generationId);
  const second = (await data.pictures.state(1, characterId)).draft!;
  expect(two.draftId).toBe(one.draftId);
  expect(two.generationId).not.toBe(one.generationId);
  expect(second.stamp).not.toBe(first.stamp);
});

test('a new generate replaces the candidate', async () => {
  const { db, data, characterId } = setup();
  const first = await data.pictures.generate(1, characterId);
  await settled(data, first.generationId);
  const second = await data.pictures.generate(1, characterId);
  expect(db.query('SELECT COUNT(*) AS n FROM picture_drafts').get()).toEqual({ n: 1 });
  await settled(data, second.generationId);
  expect((await data.pictures.state(1, characterId)).draft).toMatchObject({ id: second.draftId, status: 'ready', mime: 'image/png' });
});

test('Stop leaves the candidate stopped without bytes', async () => {
  const { data, characterId } = setup(() => ({ status: 200, json: { data: [{ b64_json: PNG_B64 }] }, delayMs: 300 }));
  const { draftId, generationId } = await data.pictures.generate(1, characterId);
  await data.pictures.stop(1, draftId);
  expect((await settled(data, generationId)).status).toBe('aborted');
  expect((await data.pictures.state(1, characterId)).draft).toMatchObject({ id: draftId, status: 'stopped', mime: null, generationId });
  expect(await data.characters.picture(1, characterId)).toBe(null);
});

test('Discard aborts a live run and removes the draft', async () => {
  const { db, data, characterId } = setup(() => ({ status: 200, json: { data: [{ b64_json: PNG_B64 }] }, delayMs: 300 }));
  const { draftId } = await data.pictures.generate(1, characterId);
  await data.pictures.discard(1, draftId);
  expect((await data.pictures.state(1, characterId)).draft).toBe(null);
  expect(db.query('SELECT COUNT(*) AS n FROM picture_drafts').get()).toEqual({ n: 0 });
  expect(await data.characters.picture(1, characterId)).toBe(null);
});

test('a failed run shows failed with the provider message and no bytes', async () => {
  const { data, characterId } = setup(() => ({ status: 404, json: { error: { message: 'no images endpoint' } } }));
  const { generationId } = await data.pictures.generate(1, characterId);
  expect((await settled(data, generationId)).status).toBe('error');
  const state = await data.pictures.state(1, characterId);
  expect(state.draft).toMatchObject({ status: 'failed', mime: null });
  expect(state.draft!.error).toBe('This connection answers, but it does not offer picture generation.');
});

test('every picture call checks the owner', async () => {
  const { data, characterId } = setup();
  await expect(data.pictures.generate(2, characterId)).rejects.toBeInstanceOf(UserError);
  const { draftId, generationId } = await data.pictures.generate(1, characterId);
  await settled(data, generationId);
  await expect(data.pictures.discard(2, draftId)).rejects.toBeInstanceOf(UserError);
  await expect(data.pictures.stop(2, draftId)).rejects.toBeInstanceOf(UserError);
});

test("finishPictureRun leaves a draft that is gone alone", () => {
  const { db } = setup();
  expect(() => finishPictureRun(db, 9999, 'done')).not.toThrow();
});

test('the scene style starts as the default, is saved, and refuses blank with its field', async () => {
  const { db, data } = setup();
  expect(DEFAULT_SCENE_STYLE).toBe(
    'Painted scene in the style of a literary book-cover illustration: a wide landscape or interior, soft directional light, warm muted palette of ochre, umber and cream, visible brushwork, calm composition, the lower left kept quiet and uncluttered. No people, no figures, no text, no border, no watermark.',
  );
  expect((await data.pictures.settings()).sceneStyle).toBe(DEFAULT_SCENE_STYLE);
  expect(await data.pictures.defaultSceneStyle()).toBe(DEFAULT_SCENE_STYLE);
  const form = new FormData();
  form.set('sceneStyle', '  Watercolour, wide.  ');
  await data.pictures.saveSettings(form);
  expect(pictureSettings.get(db)).toMatchObject({ sceneStyle: 'Watercolour, wide.', style: 'Ink' });
  const blank = new FormData();
  blank.set('sceneStyle', '   ');
  await expect(data.pictures.saveSettings(blank)).rejects.toMatchObject({ status: 400, extra: { field: 'sceneStyle' } });
  expect(pictureSettings.get(db).sceneStyle).toBe('Watercolour, wide.');
});
