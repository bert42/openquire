import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections } from '../src/lib/server/connections/repo';
import { characters } from '../src/lib/server/characters/repo';
import { createData } from '../src/lib/server/data';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import { writerSettings } from '../src/lib/server/models/settings';
import { pictureSettings, PicturesNotConfiguredError, STORY_PICTURE_SIZE } from '../src/lib/server/pictures/settings';
import { SCENE_ANGLES, SCENE_INSTRUCTION, scenePrompt } from '../src/lib/server/pictures/scene';
import * as storyPictures from '../src/lib/server/pictures/story';
import { setLimits } from '../src/lib/server/policy/limits';
import { setTrial, type TrialPolicy } from '../src/lib/server/policy/trial';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { getGeneration, liveStoryGenerationId, subscribe } from '../src/lib/server/workbench/generations';
import { testDb } from './helpers/db';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';

setDefaultTimeout(20_000);

const OWNER = LOCAL_OWNER_ID;
const ENV: Record<string, string | undefined> = {};
const SCENE = 'A lamp room at dusk, rain on the glass, a brass lens catching the last light.';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const PNG_B64 = Buffer.from(PNG).toString('base64');
const KEPT = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);
const NOTHING_TO_READ = 'Write some notes or a chapter first, so there is a story to picture.';
const NO_SCENE = 'The co-author gave no scene. Try again.';
const INTERRUPTED = 'The picture was interrupted. Try again.';
const TRIAL = 'Not available on the free trial. Add your own API key to make a story picture.';

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const chunk = (content: string) => ({ choices: [{ delta: { content } }] });
/** A streamed chat reply, after an optional pause. */
const streamed = (text: string, delayMs = 0): MockReply => ({
  stream: [...(delayMs ? [{ delayMs }] : []), chunk(text.slice(0, 10)), chunk(text.slice(10)), { choices: [], usage: { prompt_tokens: 50, completion_tokens: 20 } }, '[DONE]'],
});
/** An images reply with the given bytes, after an optional pause. */
const painted = (bytes: Uint8Array = PNG, delayMs = 0): MockReply => ({ status: 200, json: { data: [{ b64_json: Buffer.from(bytes).toString('base64') }] }, delayMs });

/**
 * A story with notes, a writer and a pictures connection on one mock (chat answers with the scene, images with a
 * PNG), and the picture size set to the portrait default.
 */
function setup(opts: { chat?: (body: any) => MockReply; images?: (body: any) => MockReply; notes?: string } = {}) {
  const m = startMockOpenAI({ chat: opts.chat ?? (() => streamed(SCENE)), images: opts.images ?? (() => painted()) });
  stops.push(m.stop);
  const db = testDb();
  const data = createData(db, ENV);
  const storyId = stories.create(db, OWNER, { title: 'The Lighthouse', newCharacters: ['Mara'] });
  stories.update(db, OWNER, storyId, { notes: opts.notes ?? '## Places\n- the lamp room' });
  const cid = connections.save(db, { name: 'Mock', baseUrl: m.url });
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: cid, model: 'writer-model' });
  pictureSettings.save(db, { connectionId: cid, model: 'image-model', size: '1024x1024', sceneStyle: 'Oil on board.' });
  return { db, data, mock: m, storyId, cid };
}

/** Resolves once the generation has ended (its onEnd has run by then). */
function ended(db: Database, id: number): Promise<string> {
  return new Promise((resolve) => {
    const row = getGeneration(db, id)!;
    if (!['pending', 'streaming'].includes(row.status)) return resolve(row.status);
    subscribe(db, id, { onDelta() {}, onEnd: (s) => resolve(s) });
  });
}

/** Waits until the story's candidate is no longer writing or painting, and returns its state. */
async function finished(db: Database, storyId: number) {
  for (let i = 0; i < 400; i++) {
    const s = storyPictures.state(db, OWNER, storyId);
    if (s.draft && s.draft.status !== 'writing' && s.draft.status !== 'painting') return s;
    if (s.draft?.generationId) await ended(db, s.draft.generationId);
    else await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('the story picture did not finish');
}

/** Waits until the candidate has the given status. */
async function until(db: Database, storyId: number, status: string) {
  for (let i = 0; i < 400; i++) {
    if (storyPictures.state(db, OWNER, storyId).draft?.status === status) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`the candidate never became ${status}`);
}

const chatRequests = (m: { requests: { path: string; body: any }[] }) => m.requests.filter((r) => r.path === '/v1/chat/completions');
const imageRequests = (m: { requests: { path: string; body: any }[] }) => m.requests.filter((r) => r.path === '/v1/images/generations');
const runRows = (db: Database) => db.query("SELECT COUNT(*) AS n FROM generations WHERE kind IN ('scene','story_picture')").get() as { n: number };
const draftRows = (db: Database) => db.query('SELECT COUNT(*) AS n FROM story_picture_drafts').get() as { n: number };

test('before any run: configured, a source, no picture and no draft', async () => {
  const { data, storyId } = setup();
  expect(await data.storyPictures.state(OWNER, storyId)).toEqual({ configured: true, trial: false, trialRefusal: null, hasSource: true, nothingToRead: null, picture: null, draft: null });
});

test('a story picture: a scene from the writer with the picked angle, then a wide picture of it', async () => {
  const { db, data, mock, storyId } = setup({ chat: () => streamed(SCENE, 200), images: () => painted(PNG, 200) });
  const { draftId, generationId } = storyPictures.start(db, ENV, OWNER, storyId, () => SCENE_ANGLES[2]!);
  expect(storyPictures.state(db, OWNER, storyId).draft).toMatchObject({ id: draftId, status: 'writing', generationId, error: null });
  // the activity indicator links to the story's settings; a notes run or a plan ask would not wait for it
  expect(await data.activity.live(OWNER)).toEqual([{ id: generationId, kind: 'scene', href: `/stories/${storyId}/settings` }]);
  expect(liveStoryGenerationId(db, storyId)).toBe(null);
  expect(await ended(db, generationId)).toBe('done');
  const painting = storyPictures.state(db, OWNER, storyId).draft!;
  expect(painting).toMatchObject({ id: draftId, status: 'painting', scene: SCENE });
  expect(painting.generationId).not.toBe(generationId);
  await ended(db, painting.generationId!);
  const ready = (await data.storyPictures.state(OWNER, storyId)).draft!;
  expect(ready).toMatchObject({ id: draftId, scene: SCENE, status: 'ready', generationId: painting.generationId, error: null });

  const [chat] = chatRequests(mock);
  expect(chat!.body.model).toBe('writer-model');
  const user = chat!.body.messages.find((m: any) => m.role === 'user').content as string;
  expect(user).toContain(SCENE_ANGLES[2]!);
  expect(user).toContain(SCENE_INSTRUCTION);
  expect(user).toContain('- the lamp room');
  const [image] = imageRequests(mock);
  expect(image!.body).toEqual({ model: 'image-model', prompt: scenePrompt(SCENE, 'Oil on board.'), size: STORY_PICTURE_SIZE, n: 1 });
  expect(STORY_PICTURE_SIZE).toBe('1536x1024');

  const candidate = await data.storyPictures.candidate(OWNER, storyId);
  expect(candidate!.mime).toBe('image/png');
  expect(Array.from(candidate!.bytes)).toEqual(Array.from(PNG));
  expect(await data.stories.picture(OWNER, storyId)).toBe(null);
});

test('the scene reads the end of the newest chapter outside the trash', async () => {
  const { db, mock, storyId } = setup();
  chapters.add(db, storyId, 'Chapter one: the first lamp.', 'generated');
  chapters.add(db, storyId, 'Chapter two: the gulls arrive.', 'generated');
  const gone = chapters.add(db, storyId, 'Chapter three: in the trash.', 'generated');
  chapters.remove(db, gone.id);
  storyPictures.start(db, ENV, OWNER, storyId, () => SCENE_ANGLES[0]!);
  await finished(db, storyId);
  const user = chatRequests(mock)[0]!.body.messages.find((m: any) => m.role === 'user').content as string;
  expect(user).toContain('Chapter two: the gulls arrive.');
  expect(user).not.toContain('the first lamp');
  expect(user).not.toContain('in the trash');
});

test('a second start replaces the candidate and stops a live run of either kind', async () => {
  const { db, data, storyId } = setup({ chat: () => streamed(SCENE, 300), images: () => painted(PNG, 400) });
  const first = await data.storyPictures.start(OWNER, storyId);
  const firstEnd = ended(db, first.generationId);
  const second = await data.storyPictures.start(OWNER, storyId);
  expect(await firstEnd).toBe('aborted');
  expect(second.generationId).not.toBe(first.generationId);
  expect(draftRows(db)).toEqual({ n: 1 });
  expect(storyPictures.state(db, OWNER, storyId).draft!.id).toBe(second.draftId);
  await ended(db, second.generationId);
  const painting = storyPictures.state(db, OWNER, storyId).draft!;
  expect(painting.status).toBe('painting');
  const paintingEnd = ended(db, painting.generationId!);
  const third = await data.storyPictures.start(OWNER, storyId);
  expect(await paintingEnd).toBe('aborted');
  expect(draftRows(db)).toEqual({ n: 1 });
  expect((await finished(db, storyId)).draft).toMatchObject({ id: third.draftId, status: 'ready' });
});

test('Stop while writing leaves the candidate stopped and sends no picture request', async () => {
  const { db, data, mock, storyId } = setup({ chat: () => streamed(SCENE, 300) });
  const { draftId, generationId } = await data.storyPictures.start(OWNER, storyId);
  await data.storyPictures.stop(OWNER, draftId);
  expect(await ended(db, generationId)).toBe('aborted');
  expect(storyPictures.state(db, OWNER, storyId).draft).toMatchObject({ id: draftId, status: 'stopped', generationId });
  await new Promise((r) => setTimeout(r, 50));
  expect(imageRequests(mock)).toHaveLength(0);
});

test('Stop while painting leaves the candidate stopped', async () => {
  const { db, data, storyId } = setup({ images: () => painted(PNG, 400) });
  const { draftId, generationId } = await data.storyPictures.start(OWNER, storyId);
  await ended(db, generationId);
  const painting = storyPictures.state(db, OWNER, storyId).draft!;
  expect(painting.status).toBe('painting');
  await data.storyPictures.stop(OWNER, draftId);
  expect(await ended(db, painting.generationId!)).toBe('aborted');
  expect(storyPictures.state(db, OWNER, storyId).draft).toMatchObject({ status: 'stopped', generationId: painting.generationId });
  expect(await data.storyPictures.candidate(OWNER, storyId)).toBe(null);
});

test('a blank scene fails with its sentence and paints nothing', async () => {
  const { db, data, mock, storyId } = setup({ chat: () => streamed('   \n  ') });
  await data.storyPictures.start(OWNER, storyId);
  expect((await finished(db, storyId)).draft).toMatchObject({ status: 'failed', error: NO_SCENE });
  expect(imageRequests(mock)).toHaveLength(0);
});

test("a picture error fails with the provider's sentence", async () => {
  const { db, data, storyId } = setup({ images: () => ({ status: 404, json: { error: { message: 'no images endpoint' } } }) });
  await data.storyPictures.start(OWNER, storyId);
  expect((await finished(db, storyId)).draft).toMatchObject({ status: 'failed', error: 'This connection answers, but it does not offer picture generation.' });
});

test('a scene with no picture run after it and nothing live is interrupted', async () => {
  const { db, data, storyId } = setup();
  await data.storyPictures.start(OWNER, storyId);
  await finished(db, storyId);
  db.query("DELETE FROM generations WHERE kind = 'story_picture'").run();
  expect(storyPictures.state(db, OWNER, storyId).draft).toMatchObject({ status: 'failed', error: INTERRUPTED });
});

test('Discard while a run is live leaves no rows and the end does not throw', async () => {
  const { db, data, storyId } = setup({ chat: () => streamed(SCENE, 200) });
  const { draftId, generationId } = await data.storyPictures.start(OWNER, storyId);
  const end = ended(db, generationId);
  await data.storyPictures.discard(OWNER, draftId);
  expect(draftRows(db)).toEqual({ n: 0 });
  expect(runRows(db)).toEqual({ n: 0 });
  expect(await end).toBe('aborted');
  await new Promise((r) => setTimeout(r, 50));
  expect(runRows(db)).toEqual({ n: 0 });
  expect(storyPictures.state(db, OWNER, storyId).draft).toBe(null);
});

test('deleting the story while a run is live leaves no rows and the end does not throw', async () => {
  for (const phase of ['writing', 'painting'] as const) {
    const { db, data, mock, storyId } = setup({ chat: () => streamed(SCENE, 200), images: () => painted(PNG, 200) });
    await data.storyPictures.start(OWNER, storyId);
    await until(db, storyId, phase);
    const end = ended(db, storyPictures.state(db, OWNER, storyId).draft!.generationId!);
    db.query('DELETE FROM stories WHERE id = ?').run(storyId);
    expect(draftRows(db)).toEqual({ n: 0 });
    expect(runRows(db)).toEqual({ n: 0 });
    await end;
    await new Promise((r) => setTimeout(r, 300));
    expect(runRows(db)).toEqual({ n: 0 });
    if (phase === 'writing') expect(imageRequests(mock)).toHaveLength(0);
  }
});

test('nothing to read is refused before any request', async () => {
  const { db, data, mock, storyId } = setup({ notes: '' });
  const bare = await data.storyPictures.state(OWNER, storyId);
  expect(bare.hasSource).toBe(false);
  expect(bare.nothingToRead).toBe(NOTHING_TO_READ);
  await expect(data.storyPictures.start(OWNER, storyId)).rejects.toMatchObject({ status: 400, message: NOTHING_TO_READ });
  chapters.add(db, storyId, '   ', 'generated');
  await expect(data.storyPictures.start(OWNER, storyId)).rejects.toMatchObject({ status: 400, message: NOTHING_TO_READ });
  expect(mock.requests).toHaveLength(0);
  stories.update(db, OWNER, storyId, { premise: 'A keeper alone on a rock.' });
  expect((await data.storyPictures.state(OWNER, storyId)).hasSource).toBe(true);
});

test('hasSource counts a chapter with text, not a blank one or one in the trash', async () => {
  const { db, data, storyId } = setup({ notes: '' });
  chapters.add(db, storyId, ' \n\t ', 'generated');
  expect((await data.storyPictures.state(OWNER, storyId)).hasSource).toBe(false);
  const written = chapters.add(db, storyId, '## One\n\nThe tide came in.', 'generated');
  expect((await data.storyPictures.state(OWNER, storyId)).hasSource).toBe(true);
  db.query("UPDATE chapters SET deleted_at = datetime('now') WHERE id = ?").run(written.id);
  expect((await data.storyPictures.state(OWNER, storyId)).hasSource).toBe(false);
});

test('pictures not set up are refused before any request', async () => {
  const { db, data, mock, storyId } = setup();
  pictureSettings.save(db, { model: null });
  expect((await data.storyPictures.state(OWNER, storyId)).configured).toBe(false);
  await expect(data.storyPictures.start(OWNER, storyId)).rejects.toBeInstanceOf(PicturesNotConfiguredError);
  expect(mock.requests).toHaveLength(0);
  expect(draftRows(db)).toEqual({ n: 0 });
});

test("a request over the writer's context is refused with the shared sentence", async () => {
  const { db, data, mock, storyId } = setup();
  writerSettings.update(db, writerSettings.global(db).id, { context_length: 10 });
  const e = await data.storyPictures.start(OWNER, storyId).then(
    () => null,
    (err) => err,
  );
  expect(e).toBeInstanceOf(UserError);
  expect(e.message).toMatch(/^This needs about [\d,]+ tokens, but the writer model takes 10\. Choose a model with a larger context in the writer settings\.$/);
  expect(mock.requests).toHaveLength(0);
  expect(draftRows(db)).toEqual({ n: 0 });
});

test("another owner's story or draft is a 404", async () => {
  const { db, data, storyId } = setup();
  const { draftId } = await data.storyPictures.start(OWNER, storyId);
  await finished(db, storyId);
  for (const call of [
    () => data.storyPictures.state(2, storyId),
    () => data.storyPictures.start(2, storyId),
    () => data.storyPictures.candidate(2, storyId),
    () => data.storyPictures.stop(2, draftId),
    () => data.storyPictures.discard(2, draftId),
  ]) {
    await expect(call()).rejects.toMatchObject({ status: 404 });
  }
  expect(draftRows(db)).toEqual({ n: 1 });
});

test('the kept picture is untouched by making, stopping and discarding a candidate', async () => {
  const { db, data, storyId } = setup();
  const version = await data.stories.setPicture(OWNER, storyId, { mime: 'image/png', bytes: KEPT, position: 20 });
  const { draftId } = await data.storyPictures.start(OWNER, storyId);
  await finished(db, storyId);
  await data.storyPictures.stop(OWNER, draftId);
  expect(storyPictures.state(db, OWNER, storyId).picture).toEqual({ version, position: 20 });
  await data.storyPictures.discard(OWNER, draftId);
  expect(Array.from((await data.stories.picture(OWNER, storyId))!.bytes)).toEqual(Array.from(KEPT));
  expect(await data.stories.pictureInfo(OWNER, storyId)).toEqual({ version, position: 20 });
});

test('a raw candidate over the hosted picture limit but under 20 MB is kept', async () => {
  const big = new Uint8Array(4000);
  big.set(PNG);
  const { db, data, storyId } = setup({ images: () => painted(big) });
  setLimits(db, { stories: 10, chapters: 100, characters: 10, gallery: 10, pictureBytes: 1000, userBytes: 1e9, runs: 5, usedBytes: () => 0 });
  await data.storyPictures.start(OWNER, storyId);
  expect((await finished(db, storyId)).draft!.status).toBe('ready');
  expect((await data.storyPictures.candidate(OWNER, storyId))!.bytes.byteLength).toBe(4000);
  setLimits(db, null);
});

test('making a story picture does not move the story on the Stories page', async () => {
  const { db, data, storyId } = setup();
  db.query("UPDATE stories SET updated_at = '2025-01-01 00:00:00'").run();
  const before = stories.cards(db, OWNER).find((c) => c.id === storyId)!.workedAt;
  await data.storyPictures.start(OWNER, storyId);
  await finished(db, storyId);
  expect(stories.cards(db, OWNER).find((c) => c.id === storyId)!.workedAt).toBe(before);
});

test('the hosted run limit counts the scene run and the picture run', async () => {
  const { db, data, storyId } = setup({ chat: () => streamed(SCENE, 200), images: () => painted(PNG, 300) });
  const characterId = characters.create(db, OWNER, { name: 'Ilse', looks: 'Tall.' });
  setLimits(db, { stories: 10, chapters: 100, characters: 10, gallery: 10, pictureBytes: 1e6, userBytes: 1e9, runs: 1, usedBytes: () => 0 });
  await data.storyPictures.start(OWNER, storyId);
  await expect(data.pictures.generate(OWNER, characterId)).rejects.toMatchObject({ status: 409, message: 'Two things are already running. Wait for one to finish or stop it.' });
  await until(db, storyId, 'painting');
  await expect(data.pictures.generate(OWNER, characterId)).rejects.toMatchObject({ status: 409 });
  await finished(db, storyId);
  setLimits(db, null);
});

test('a hosted account whose writer would be the trial is told the story picture is not on the trial', async () => {
  const { db, data, mock, storyId } = setup();
  const hosted: TrialPolicy = {
    conn: null,
    model: '',
    editorModel: '',
    reasoningEffort: 'off',
    maxTokens: { brainstorm: 0, chapter: 0, check: 0 },
    inputTokens: 0,
    state: () => ({ brainstorm: 'off', chapter: 'off', check: 'off' }),
    begin: () => {
      throw new Error('no trial');
    },
    finish: () => {},
  };
  setTrial(db, hosted);
  expect((await data.storyPictures.state(OWNER, storyId)).trial).toBe(false);
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: null });
  const hostedState = await data.storyPictures.state(OWNER, storyId);
  expect(hostedState.trial).toBe(true);
  expect(hostedState.trialRefusal).toEqual({ text: TRIAL, link: { href: '/settings/connections', label: 'add a connection' } });
  const e = await data.storyPictures.start(OWNER, storyId).then(
    () => null,
    (err) => err,
  );
  expect(e).toBeInstanceOf(UserError);
  expect(e.message).toBe(TRIAL);
  expect(e.extra?.link?.href).toBe('/settings/connections');
  expect(mock.requests).toHaveLength(0);
  setTrial(db, null);
});
