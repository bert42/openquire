import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { characters } from '../src/lib/server/characters/repo';
import { addStarter, create, importCard, setPicture } from '../src/lib/server/characters/service';
import { UserError } from '../src/lib/server/errors';
import type { ChatParams, Conn } from '../src/lib/server/llm/client';
import { drafts } from '../src/lib/server/workbench/drafts';
import { threads } from '../src/lib/server/workbench/threads';
import { cachedSize, megabytes, checkCount, checkGallery, checkPicture, checkRoom, checkRuns, setLimits, type Limits } from '../src/lib/server/policy/limits';
import { STARTERS } from '../src/lib/server/starters/index';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { abortGeneration, getGeneration, startGeneration, startPictureGeneration, subscribe } from '../src/lib/server/workbench/generations';
import type { ImageRequest } from '../src/lib/server/pictures/images';
import { testDb } from './helpers/db';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';

setDefaultTimeout(20_000);

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const OWNER = 1;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const BIG = { stories: 1000, chapters: 1000, characters: 1000, gallery: 1000, pictureBytes: 1_000_000, userBytes: 1_000_000, runs: 1000, usedBytes: () => 0 };

/** A fresh database with the given limits on top of generous ones. */
function limited(over: Partial<Limits> = {}): Database {
  const db = testDb();
  setLimits(db, { ...BIG, ...over });
  return db;
}

/** The refusal a call throws, or null when it does not throw. */
function refusal(fn: () => unknown): { message: string; status: number } | null {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof UserError) return { message: e.message, status: e.status };
    throw e;
  }
}

test('without limits (local mode) nothing is refused', () => {
  const db = testDb();
  checkCount(db, 'stories', 1e9);
  checkCount(db, 'chapters', 1e9);
  checkCount(db, 'characters', 1e9);
  checkGallery(db, 1e9);
  checkPicture(db, 1e12);
  checkRoom(db);
  checkRuns(db, 1e9);
  for (let i = 0; i < 25; i++) stories.create(db, OWNER, { title: 'S' + i });
  expect(db.query('SELECT COUNT(*) AS n FROM stories').get()).toEqual({ n: 25 });
  setLimits(db, { ...BIG, stories: 1 });
  setLimits(db, null);
  stories.create(db, OWNER, { title: 'More' });
});

test('checks: the verbatim sentences, one below the limit passes, at it refuses', () => {
  const db = limited({ stories: 20, chapters: 200, characters: 100, gallery: 30, pictureBytes: 2_097_152, userBytes: 52_428_800, runs: 2 });
  checkCount(db, 'stories', 19);
  expect(refusal(() => checkCount(db, 'stories', 20))).toEqual({ message: 'You have reached the limit of 20 stories. Delete one to make room.', status: 409 });
  checkCount(db, 'chapters', 199);
  expect(refusal(() => checkCount(db, 'chapters', 200))).toEqual({ message: 'You have reached the limit of 200 chapters in this story. Delete one to make room.', status: 409 });
  checkCount(db, 'characters', 99);
  expect(refusal(() => checkCount(db, 'characters', 100))).toEqual({ message: 'You have reached the limit of 100 characters. Delete one to make room.', status: 409 });
  checkGallery(db, 29);
  expect(refusal(() => checkGallery(db, 30))).toEqual({ message: 'You have reached the limit of 30 pictures for this character. Delete one to make room.', status: 409 });
  checkPicture(db, 2_097_152);
  expect(refusal(() => checkPicture(db, 2_097_153))).toEqual({ message: 'A picture can be 2 MB at most.', status: 413 });
  checkRuns(db, 1);
  expect(refusal(() => checkRuns(db, 2))).toEqual({ message: 'Two things are already running. Wait for one to finish or stop it.', status: 409 });
  let used = 52_428_799;
  setLimits(db, { ...BIG, userBytes: 52_428_800, usedBytes: () => used });
  checkRoom(db);
  used = 52_428_800;
  expect(refusal(() => checkRoom(db))).toEqual({ message: 'Your account is full (50 MB). Delete stories, characters or pictures to make room.', status: 413 });
});

test('limits are per database', () => {
  const a = limited({ stories: 1 });
  const b = limited({ stories: 1 });
  stories.create(a, OWNER, { title: 'A' });
  stories.create(b, OWNER, { title: 'B' });
  expect(refusal(() => stories.create(a, OWNER, { title: 'A2' }))?.status).toBe(409);
});

test('stories: the create function refuses at the limit; a refused create adds nothing', () => {
  const db = limited({ stories: 2, characters: 3 });
  stories.create(db, OWNER, { title: 'One' });
  stories.create(db, OWNER, { title: 'Two' });
  expect(refusal(() => stories.create(db, OWNER, { title: 'Three' }))?.message).toBe('You have reached the limit of 2 stories. Delete one to make room.');
  expect(db.query('SELECT COUNT(*) AS n FROM stories').get()).toEqual({ n: 2 });
  // the New story form's new characters count against the character limit, and the whole story is rolled back
  const db2 = limited({ characters: 1 });
  expect(refusal(() => stories.create(db2, OWNER, { title: 'Cast', newCharacters: ['A', 'B'] }))?.message).toContain('1 characters');
  expect(db2.query('SELECT COUNT(*) AS n FROM stories').get()).toEqual({ n: 0 });
});

test('chapters: add (hand made, imported, Accept, Use as draft) refuses at the limit, per story; restore refuses too', () => {
  const db = limited({ chapters: 2 });
  const s1 = stories.create(db, OWNER, { title: 'One' });
  const s2 = stories.create(db, OWNER, { title: 'Two' });
  chapters.add(db, s1, 'a', 'imported');
  const second = chapters.add(db, s1, 'b', 'generated');
  expect(refusal(() => chapters.add(db, s1, 'c', 'imported'))?.message).toBe('You have reached the limit of 2 chapters in this story. Delete one to make room.');
  chapters.add(db, s2, 'other story is separate', 'imported');
  // a trashed chapter makes room; bringing it back needs room again
  chapters.remove(db, second.id);
  chapters.add(db, s1, 'c', 'imported');
  expect(refusal(() => chapters.restore(db, second.id))?.status).toBe(409);
  expect(chapters.get(db, second.id)!.deleted_at).not.toBeNull();
});

test('chapters: a full account refuses a chapter', () => {
  const db = limited();
  const id = stories.create(db, OWNER, { title: 'S' });
  setLimits(db, { ...BIG, userBytes: 10, usedBytes: () => 10 });
  expect(refusal(() => chapters.add(db, id, 'text', 'imported'))?.status).toBe(413);
});

test('characters: create, a card import and a starter refuse at the limit', () => {
  const db = limited({ characters: 2 });
  create(db, OWNER, 'Mara');
  characters.create(db, OWNER, { name: 'Ben' });
  const sentence = 'You have reached the limit of 2 characters. Delete one to make room.';
  expect(refusal(() => create(db, OWNER, 'Cleo'))?.message).toBe(sentence);
  expect(refusal(() => characters.create(db, OWNER, { name: 'Dan' }))?.message).toBe(sentence);
  const card = new TextEncoder().encode(JSON.stringify({ name: 'Nova', description: 'A pilot.' }));
  expect(refusal(() => importCard(db, OWNER, card, null))?.message).toBe(sentence);
  expect(refusal(() => addStarter(db, OWNER, STARTERS[0]!, null))?.message).toBe(sentence);
  expect(db.query('SELECT COUNT(*) AS n FROM characters').get()).toEqual({ n: 2 });
});

test('pictures: setPicture refuses over the picture limit and when the account is full; removing always works', () => {
  const db = limited({ pictureBytes: PNG.length });
  const id = create(db, OWNER, 'Mara');
  expect(setPicture(db, OWNER, id, { mime: 'image/png', bytes: PNG })).toBeGreaterThan(0);
  setLimits(db, { ...BIG, pictureBytes: PNG.length - 1 });
  expect(refusal(() => setPicture(db, OWNER, id, { mime: 'image/png', bytes: PNG }))).toEqual({ message: 'A picture can be 0.0 MB at most.', status: 413 });
  setLimits(db, { ...BIG, userBytes: 5, usedBytes: () => 5 });
  expect(refusal(() => setPicture(db, OWNER, id, { mime: 'image/png', bytes: PNG }))?.message).toStartWith('Your account is full');
  expect(setPicture(db, OWNER, id, null)).toBe(0);
});

test('pictures: a card import with a too-large picture adds no character', () => {
  const db = limited({ pictureBytes: 2 });
  const card = new TextEncoder().encode(JSON.stringify({ name: 'Nova', description: 'A pilot.' }));
  expect(refusal(() => importCard(db, OWNER, card, { mime: 'image/png', bytes: PNG }))?.status).toBe(413);
  expect(db.query('SELECT COUNT(*) AS n FROM characters').get()).toEqual({ n: 0 });
});

test('usedBytes is read at most once every 10 seconds', () => {
  let clock = 1_000;
  let reads = 0;
  let size = 5;
  const used = cachedSize(() => {
    reads++;
    return size;
  }, 10_000, () => clock);
  expect(used()).toBe(5);
  size = 9;
  clock += 9_999;
  expect(used()).toBe(5);
  expect(reads).toBe(1);
  clock += 1;
  expect(used()).toBe(9);
  expect(reads).toBe(2);
});

const params: ChatParams = { model: 'mock-model', messages: [{ role: 'user', content: 'Write.' }], temperature: 0.7, maxTokens: 100, reasoningEffort: 'low' };

/** Starts a brainstorm generation in a new story of the database. */
function startRun(db: Database, conn: Conn, title: string): number {
  const storyId = stories.create(db, OWNER, { title });
  const threadId = (db.query('SELECT id FROM threads WHERE story_id = ?').get(storyId) as { id: number }).id;
  const messageId = Number(db.query("INSERT INTO messages (thread_id, role) VALUES (?, 'assistant')").run(threadId).lastInsertRowid);
  return startGeneration(db, { scope: { threadId }, target: { kind: 'brainstorm', messageId }, conn, params });
}

/** A connection to a mock provider that never answers. */
function hanging(): Conn {
  const m = startMockOpenAI({ chat: () => ({ hang: true }) });
  stops.push(m.stop);
  return { name: 'mock', baseUrl: m.url, apiKey: null, timeoutMs: 5000, extraHeaders: {} };
}

test('runs: a third run is refused while two are live, and allowed again when one ends', async () => {
  const db = limited({ runs: 2 });
  const conn = hanging();
  const a = startRun(db, conn, 'A');
  const b = startRun(db, conn, 'B');
  expect(refusal(() => startRun(db, conn, 'C'))).toEqual({ message: 'Two things are already running. Wait for one to finish or stop it.', status: 409 });
  const ended = new Promise<void>((resolve) => subscribe(db, a, { onDelta() {}, onEnd: () => resolve() }));
  abortGeneration(db, a);
  await ended;
  const c = startRun(db, conn, 'D');
  for (const id of [b, c]) abortGeneration(db, id);
  expect(getGeneration(db, b)).not.toBeNull();
});

const imageRequest: ImageRequest = { model: 'image-model', prompt: 'A keeper of the north light.', size: '1024x1536' };

/** A picture draft for a new character, and a mock images endpoint answering with the given image. */
function pictureRun(db: Database, bytes: Uint8Array, reply: Partial<MockReply> = {}) {
  const b64 = Buffer.from(bytes).toString('base64');
  const m = startMockOpenAI({ images: () => ({ status: 200, json: { data: [{ b64_json: b64 }] }, ...reply }) as MockReply });
  stops.push(m.stop);
  const conn: Conn = { name: 'mock', baseUrl: m.url, apiKey: null, timeoutMs: 5000, extraHeaders: {} };
  const characterId = characters.create(db, OWNER, { name: 'Ilse' });
  const draftId = Number(db.query('INSERT INTO picture_drafts (character_id, prompt) VALUES (?, ?)').run(characterId, imageRequest.prompt).lastInsertRowid);
  const id = startPictureGeneration(db, { ownerId: OWNER, draftId, conn, request: imageRequest });
  return { draftId, id };
}

/** Waits for a generation to end. */
function ended(db: Database, id: number): Promise<{ status: string; error?: string }> {
  return new Promise((resolve) => {
    const row = getGeneration(db, id);
    if (row && !['pending', 'streaming'].includes(row.status)) return resolve({ status: row.status, error: row.error ?? undefined });
    subscribe(db, id, { onDelta() {}, onEnd: (status, error) => resolve({ status, error }) });
  });
}

test('a picture candidate over the picture limit is not kept; one within it is', async () => {
  const db = limited({ pictureBytes: PNG.length - 1 });
  const big = pictureRun(db, PNG);
  expect(await ended(db, big.id)).toEqual({ status: 'error', error: 'A picture can be 0.0 MB at most.' });
  expect(db.query('SELECT bytes FROM picture_drafts WHERE id = ?').get(big.draftId)).toEqual({ bytes: null });
  const ok = limited({ pictureBytes: PNG.length });
  const fits = pictureRun(ok, PNG);
  expect((await ended(ok, fits.id)).status).toBe('done');
  expect((ok.query('SELECT length(bytes) AS n FROM picture_drafts WHERE id = ?').get(fits.draftId) as { n: number }).n).toBe(PNG.length);
});

test('a picture run counts as a run', () => {
  const db = limited({ runs: 1 });
  const conn = hanging();
  const first = startRun(db, conn, 'A');
  expect(() => pictureRun(db, PNG)).toThrow('Two things are already running');
  abortGeneration(db, first);
});

test('megabytes: whole stay whole, below 10 one decimal, above 10 rounded', () => {
  expect(megabytes(2_097_152)).toBe('2');
  expect(megabytes(52_428_800)).toBe('50');
  expect(megabytes(1_572_864)).toBe('1.5');
  expect(megabytes(1000)).toBe('0.0');
  expect(megabytes(65_536)).toBe('0.1');
  expect(megabytes(11_000_000)).toBe('10');
});

test('a full account refuses a chapter revision, a draft version and a message; trashing a chapter and editing in place still work', () => {
  const db = limited();
  const storyId = stories.create(db, OWNER, { title: 'S' });
  const ch = chapters.add(db, storyId, 'first', 'imported');
  const threadId = (db.query('SELECT id FROM threads WHERE story_id = ?').get(storyId) as { id: number }).id;
  chapters.update(db, ch.id, 'first, edited just now'); // an edit revision, while there is room
  setLimits(db, { ...BIG, userBytes: 10, usedBytes: () => 10 });
  const full = 'Your account is full';
  expect(refusal(() => chapters.update(db, ch.id, 'again', new Date(Date.now() + 3_600_000), false))?.message).toStartWith(full);
  expect(refusal(() => drafts.create(db, threadId, ''))?.message).toStartWith(full);
  expect(refusal(() => threads.addMessage(db, threadId, 'user', 'hi'))?.message).toStartWith(full);
  expect(chapters.get(db, ch.id)!.body).toBe('first, edited just now'); // the refused edit changed nothing
  chapters.remove(db, ch.id); // freeing space is never refused
  expect(chapters.get(db, ch.id)!.deleted_at).not.toBeNull();
});
