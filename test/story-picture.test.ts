import { expect, test } from 'bun:test';
import { UserError } from '../src/lib/server/errors';
import { characters } from '../src/lib/server/characters/repo';
import { setPicture as setCharacterPicture } from '../src/lib/server/characters/service';
import { everything } from '../src/lib/server/export/everything';
import { setLimits, type Limits } from '../src/lib/server/policy/limits';
import { stories } from '../src/lib/server/stories/repo';
import { storyPicture } from '../src/lib/server/stories/picture';
import { testDb } from './helpers/db';
import { makePng } from './helpers/png';

const png = (extra = 0) => makePng([{ type: 'IDAT', data: new Uint8Array(extra) }]);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
const webp = new Uint8Array([...new TextEncoder().encode('RIFF'), 0, 0, 0, 0, ...new TextEncoder().encode('WEBP')]);

/** The message and status of what a call refuses with, or null. */
function refusal(fn: () => unknown): { message: string; status: number } | null {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof UserError) return { message: e.message, status: e.status };
    throw e;
  }
}

test('a kept picture reads back with a type decided from the bytes; PNG, JPEG and WebP are accepted', () => {
  const db = testDb();
  const id = stories.create(db, 1, { title: 'A' });
  expect(storyPicture.info(db, 1, id)).toBeNull();
  for (const [bytes, mime] of [[png(), 'image/png'], [jpeg, 'image/jpeg'], [webp, 'image/webp']] as const) {
    storyPicture.set(db, 1, id, { mime: 'application/x-lies', bytes });
    expect(storyPicture.get(db, 1, id)).toEqual({ mime, bytes });
  }
  expect(refusal(() => storyPicture.set(db, 1, id, { mime: 'image/png', bytes: new TextEncoder().encode('just text') }))).toEqual({ message: 'A picture must be a PNG, JPEG or WebP image.', status: 400 });
});

test('the version rises on every set and never repeats, also after a removal and for a reused id', () => {
  const db = testDb();
  const id = stories.create(db, 1, { title: 'A' });
  const seen: number[] = [];
  for (let i = 0; i < 3; i++) seen.push(storyPicture.set(db, 1, id, { mime: 'image/png', bytes: png(i) }));
  expect(seen[1]!).toBeGreaterThan(seen[0]!);
  expect(seen[2]!).toBeGreaterThan(seen[1]!);
  storyPicture.remove(db, 1, id);
  seen.push(storyPicture.set(db, 1, id, { mime: 'image/png', bytes: png() }));
  db.query('DELETE FROM stories WHERE id = ?').run(id);
  const other = stories.create(db, 1, { title: 'B' });
  seen.push(storyPicture.set(db, 1, other, { mime: 'image/png', bytes: png() }));
  expect(new Set(seen).size).toBe(seen.length);
  expect(storyPicture.info(db, 1, other)?.version).toBe(seen[4]!);
});

test('the version counter is shared with character pictures, so no number is given out twice', () => {
  const db = testDb();
  const id = stories.create(db, 1, { title: 'A' });
  const c = characters.create(db, 1, { name: 'Mara' });
  const a = setCharacterPicture(db, 1, c, { mime: 'image/png', bytes: png() });
  const b = storyPicture.set(db, 1, id, { mime: 'image/png', bytes: png() });
  expect(b).toBeGreaterThan(a);
});

test('the position is 50 by default, kept on a replace, set with the picture or on its own, and an integer from 0 to 100', () => {
  const db = testDb();
  const id = stories.create(db, 1, { title: 'A' });
  storyPicture.set(db, 1, id, { mime: 'image/png', bytes: png() });
  expect(storyPicture.info(db, 1, id)?.position).toBe(50);
  storyPicture.setPosition(db, 1, id, 20);
  storyPicture.set(db, 1, id, { mime: 'image/png', bytes: png(1) });
  expect(storyPicture.info(db, 1, id)?.position).toBe(20);
  storyPicture.set(db, 1, id, { mime: 'image/png', bytes: png(2), position: 0 });
  expect(storyPicture.info(db, 1, id)?.position).toBe(0);
  storyPicture.setPosition(db, 1, id, 100);
  expect(storyPicture.info(db, 1, id)?.position).toBe(100);
  const wrong = { message: 'The position must be between 0 and 100.', status: 400 };
  for (const p of [-1, 101, 12.5, Number.NaN, Infinity]) {
    expect(refusal(() => storyPicture.setPosition(db, 1, id, p))).toEqual(wrong);
    expect(refusal(() => storyPicture.set(db, 1, id, { mime: 'image/png', bytes: png(), position: p }))).toEqual(wrong);
  }
  expect(storyPicture.info(db, 1, id)?.position).toBe(100);
  // a position with no kept picture has nothing to move
  const bare = stories.create(db, 1, { title: 'B' });
  expect(refusal(() => storyPicture.setPosition(db, 1, bare, 10))?.status).toBe(404);
});

test('remove leaves nothing: reading gives null and the card shows version 0', () => {
  const db = testDb();
  const id = stories.create(db, 1, { title: 'A' });
  storyPicture.set(db, 1, id, { mime: 'image/png', bytes: png() });
  expect(stories.cards(db, 1)[0]!.pictureVersion).toBeGreaterThan(0);
  storyPicture.remove(db, 1, id);
  expect(storyPicture.get(db, 1, id)).toBeNull();
  expect(storyPicture.info(db, 1, id)).toBeNull();
  expect(stories.cards(db, 1)[0]).toMatchObject({ pictureVersion: 0, picturePosition: 50 });
  storyPicture.remove(db, 1, id); // nothing kept: not an error
});

test('every function answers 404 "Story not found" for another owner\'s story, and reads see nothing', () => {
  const db = testDb();
  const mine = stories.create(db, 1, { title: 'Mine' });
  storyPicture.set(db, 1, mine, { mime: 'image/png', bytes: png() });
  const calls: (() => unknown)[] = [
    () => storyPicture.set(db, 2, mine, { mime: 'image/png', bytes: png() }),
    () => storyPicture.setPosition(db, 2, mine, 10),
    () => storyPicture.remove(db, 2, mine),
  ];
  for (const call of calls) expect(refusal(call)).toEqual({ message: 'Story not found', status: 404 });
  expect(storyPicture.get(db, 2, mine)).toBeNull();
  expect(storyPicture.info(db, 2, mine)).toBeNull();
  expect(storyPicture.get(db, 1, mine)).not.toBeNull();
  expect(refusal(() => storyPicture.set(db, 1, 9999, { mime: 'image/png', bytes: png() }))?.status).toBe(404);
});

test('deleting the story deletes its picture row', () => {
  const db = testDb();
  const id = stories.create(db, 1, { title: 'A' });
  storyPicture.set(db, 1, id, { mime: 'image/png', bytes: png() });
  db.query('DELETE FROM stories WHERE id = ?').run(id);
  expect((db.query('SELECT COUNT(*) AS n FROM story_pictures').get() as { n: number }).n).toBe(0);
});

test('with limits: a picture over the limit and a full account are refused with their sentences', () => {
  const db = testDb();
  const id = stories.create(db, 1, { title: 'A' });
  const limits: Limits = { stories: 9, chapters: 9, characters: 9, gallery: 9, pictureBytes: 2 * 1024 * 1024, userBytes: 50 * 1024 * 1024, runs: 2, usedBytes: () => 0 };
  setLimits(db, limits);
  expect(refusal(() => storyPicture.set(db, 1, id, { mime: 'image/png', bytes: png(2 * 1024 * 1024 + 1) }))).toEqual({ message: 'A picture can be 2 MB at most.', status: 413 });
  expect(storyPicture.info(db, 1, id)).toBeNull();
  setLimits(db, { ...limits, usedBytes: () => limits.userBytes });
  expect(refusal(() => storyPicture.set(db, 1, id, { mime: 'image/png', bytes: png() }))).toEqual({ message: 'Your account is full (50 MB). Delete stories, characters or pictures to make room.', status: 413 });
  setLimits(db, null);
  expect(refusal(() => storyPicture.set(db, 1, id, { mime: 'image/png', bytes: png(2 * 1024 * 1024 + 1) }))).toBeNull();
  expect(refusal(() => storyPicture.set(db, 1, id, { mime: 'image/png', bytes: png(5 * 1024 * 1024) }))).toEqual({ message: 'A picture can be 5 MB at most.', status: 400 });
});

test('cards carry the cast as id, name and picture version in cast order, and never a byte column', () => {
  const db = testDb();
  const id = stories.create(db, 1, { title: 'A', newCharacters: ['Mara', 'Ewan'] });
  const [mara, ewan] = stories.cards(db, 1)[0]!.cast;
  expect(mara).toMatchObject({ name: 'Mara', pictureVersion: 0 });
  expect(ewan).toMatchObject({ name: 'Ewan', pictureVersion: 0 });
  const v = setCharacterPicture(db, 1, ewan!.id, { mime: 'image/png', bytes: png() });
  const card = stories.cards(db, 1)[0]!;
  expect(card.cast).toEqual([{ id: mara!.id, name: 'Mara', pictureVersion: 0 }, { id: ewan!.id, name: 'Ewan', pictureVersion: v }]);
  const sv = storyPicture.set(db, 1, id, { mime: 'image/png', bytes: png(), position: 30 });
  expect(stories.cards(db, 1)[0]).toMatchObject({ pictureVersion: sv, picturePosition: 30 });
  expect(JSON.stringify(stories.cards(db, 1))).not.toContain('bytes');
});

test('Download everything holds the story picture beside the story files and names it in the story JSON', () => {
  const db = testDb();
  const withPic = stories.create(db, 1, { title: 'Has One' });
  stories.create(db, 1, { title: 'Has None' });
  const bytes = png(7);
  storyPicture.set(db, 1, withPic, { mime: 'image/png', bytes });
  const files = everything(db, 1);
  const names = files.map((f) => f.name);
  expect(names).toContain('stories/1-has-one.png');
  expect(names).not.toContain('stories/2-has-none.png');
  expect(files.find((f) => f.name === 'stories/1-has-one.png')!.data).toEqual(bytes);
  const json = (n: string) => JSON.parse(new TextDecoder().decode(files.find((f) => f.name === n)!.data));
  expect(json('stories/1-has-one.json').picture).toBe('stories/1-has-one.png');
  expect(json('stories/2-has-none.json').picture).toBeNull();
  for (const n of names) expect(n).toMatch(/^[a-z0-9.-]+(\/[a-z0-9.-]+)?$/);
});
