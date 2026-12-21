import type { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { add, bytes, list, remove } from '../src/lib/server/characters/gallery';
import { create, get, picture, remove as removeCharacter, setPicture } from '../src/lib/server/characters/service';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import { setLimits, type Limits } from '../src/lib/server/policy/limits';
import { testDb } from './helpers/db';

const OWNER = LOCAL_OWNER_ID;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
const BIG = { stories: 1000, chapters: 1000, characters: 1000, gallery: 30, pictureBytes: 1_000_000, userBytes: 1_000_000, runs: 1000, usedBytes: () => 0 };

/** A test database with the given limits over generous ones. */
function limited(over: Partial<Limits> = {}): Database {
  const db = testDb();
  setLimits(db, { ...BIG, ...over });
  return db;
}

/** The refusal a call throws, or null. */
function refusal(fn: () => unknown): { message: string; status: number } | null {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof UserError) return { message: e.message, status: e.status };
    throw e;
  }
}

test('add then list gives the pictures oldest first with isPortrait false, and bytes keeps what was stored', () => {
  const db = testDb();
  const id = create(db, OWNER, 'Mara');
  const first = add(db, OWNER, id, PNG, null);
  const second = add(db, OWNER, id, WEBP, null);
  expect(first).not.toBe(second);
  const items = list(db, OWNER, id);
  expect(items.map((i) => i.id)).toEqual([first, second]);
  expect(items.every((i) => i.isPortrait === false)).toBe(true);
  expect(items[0]!.createdAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  expect(bytes(db, OWNER, id, first, 'picture')).toEqual({ mime: 'image/png', bytes: PNG });
  expect(bytes(db, OWNER, id, second, 'picture')).toEqual({ mime: 'image/webp', bytes: WEBP });
  expect(list(db, OWNER, id)[0]).not.toHaveProperty('bytes');
});

test('bytes sells the thumb with its own type from its bytes, and falls back to the picture without one', () => {
  const db = testDb();
  const id = create(db, OWNER, 'Mara');
  const withThumb = add(db, OWNER, id, PNG, WEBP);
  expect(bytes(db, OWNER, id, withThumb, 'thumb')).toEqual({ mime: 'image/webp', bytes: WEBP });
  expect(bytes(db, OWNER, id, withThumb, 'picture')).toEqual({ mime: 'image/png', bytes: PNG });
  const without = add(db, OWNER, id, JPEG, null);
  expect(bytes(db, OWNER, id, without, 'thumb')).toEqual({ mime: 'image/jpeg', bytes: JPEG });
});

test('another owner and another character: list, add and remove refuse with 404; bytes returns null', () => {
  const db = testDb();
  const mara = create(db, OWNER, 'Mara');
  const ben = create(db, OWNER, 'Ben');
  const pic = add(db, OWNER, mara, PNG, null);
  const others = add(db, OWNER, ben, PNG, null);
  const foreign = create(db, OWNER + 1, 'Else');
  expect(refusal(() => list(db, OWNER + 1, mara))?.status).toBe(404);
  expect(refusal(() => add(db, OWNER + 1, mara, PNG, null))?.status).toBe(404);
  expect(refusal(() => remove(db, OWNER + 1, mara, pic))?.status).toBe(404);
  expect(refusal(() => list(db, OWNER, foreign))?.status).toBe(404);
  expect(bytes(db, OWNER + 1, mara, pic, 'picture')).toBeNull();
  expect(bytes(db, OWNER, mara, others, 'picture')).toBeNull();
  expect(bytes(db, OWNER, mara, others, 'thumb')).toBeNull();
  expect(refusal(() => remove(db, OWNER, mara, others))).toEqual({ message: 'Picture not found', status: 404 });
  expect(list(db, OWNER, ben).map((i) => i.id)).toEqual([others]);
});

test('add refuses a picture or thumb that is not an image, and a picture over 5 MB', () => {
  const db = testDb();
  const id = create(db, OWNER, 'Mara');
  const text = new TextEncoder().encode('not an image');
  expect(refusal(() => add(db, OWNER, id, text, null))).toEqual({ message: 'A picture must be a PNG, JPEG or WebP image.', status: 400 });
  expect(refusal(() => add(db, OWNER, id, PNG, text))).toEqual({ message: 'A picture must be a PNG, JPEG or WebP image.', status: 400 });
  const huge = new Uint8Array(5 * 1024 * 1024 + 1);
  huge.set(PNG);
  expect(refusal(() => add(db, OWNER, id, huge, null))).toEqual({ message: 'A picture can be 5 MB at most.', status: 400 });
  expect(list(db, OWNER, id)).toEqual([]);
});

test('add obeys the hosted picture limit, the room check and the per-character gallery limit', () => {
  const db = limited({ pictureBytes: PNG.byteLength - 1 });
  const id = create(db, OWNER, 'Mara');
  expect(refusal(() => add(db, OWNER, id, PNG, null))?.status).toBe(413);
  setLimits(db, { ...BIG, userBytes: 5, usedBytes: () => 5 });
  expect(refusal(() => add(db, OWNER, id, PNG, null))?.status).toBe(413);
  setLimits(db, { ...BIG, gallery: 2 });
  add(db, OWNER, id, PNG, null);
  add(db, OWNER, id, PNG, null);
  expect(refusal(() => add(db, OWNER, id, PNG, null))).toEqual({
    message: 'You have reached the limit of 2 pictures for this character. Delete one to make room.',
    status: 409,
  });
  // the count is per character
  const ben = create(db, OWNER, 'Ben');
  expect(add(db, OWNER, ben, PNG, null)).toBeGreaterThan(0);
  expect(list(db, OWNER, id)).toHaveLength(2);
});

test('with the default limit of 30 the 31st picture is refused', () => {
  const db = limited();
  const id = create(db, OWNER, 'Mara');
  for (let i = 0; i < 30; i++) add(db, OWNER, id, PNG, null);
  expect(refusal(() => add(db, OWNER, id, PNG, null))).toEqual({
    message: 'You have reached the limit of 30 pictures for this character. Delete one to make room.',
    status: 409,
  });
});

test('a thumb over 256 KiB is stored as no thumb; the picture is still added', () => {
  const db = testDb();
  const id = create(db, OWNER, 'Mara');
  const bigThumb = new Uint8Array(262_145);
  bigThumb.set(PNG);
  const pic = add(db, OWNER, id, PNG, bigThumb);
  expect((db.query('SELECT thumb FROM character_gallery WHERE id = ?').get(pic) as { thumb: Uint8Array | null }).thumb).toBeNull();
  expect(bytes(db, OWNER, id, pic, 'thumb')).toEqual({ mime: 'image/png', bytes: PNG });
  const small = new Uint8Array(262_144);
  small.set(PNG);
  const kept = add(db, OWNER, id, PNG, small);
  expect((bytes(db, OWNER, id, kept, 'thumb')!.bytes as Uint8Array).byteLength).toBe(262_144);
});

test('setPicture with a gallery id marks that row and clears the others; without one, or null, it clears every mark', () => {
  const db = testDb();
  const id = create(db, OWNER, 'Mara');
  const first = add(db, OWNER, id, PNG, null);
  const second = add(db, OWNER, id, WEBP, null);
  setPicture(db, OWNER, id, { mime: 'image/png', bytes: PNG }, first);
  expect(list(db, OWNER, id).map((i) => [i.id, i.isPortrait])).toEqual([
    [first, true],
    [second, false],
  ]);
  setPicture(db, OWNER, id, { mime: 'image/png', bytes: PNG }, second);
  expect(list(db, OWNER, id).map((i) => [i.id, i.isPortrait])).toEqual([
    [first, false],
    [second, true],
  ]);
  setPicture(db, OWNER, id, { mime: 'image/png', bytes: PNG });
  expect(list(db, OWNER, id).every((i) => !i.isPortrait)).toBe(true);
  setPicture(db, OWNER, id, { mime: 'image/png', bytes: PNG }, first);
  expect(list(db, OWNER, id)[0]!.isPortrait).toBe(true);
  setPicture(db, OWNER, id, null);
  expect(list(db, OWNER, id).every((i) => !i.isPortrait)).toBe(true);
});

test('a gallery id of another character throws 404 and changes nothing', () => {
  const db = testDb();
  const mara = create(db, OWNER, 'Mara');
  const ben = create(db, OWNER, 'Ben');
  const maraPic = add(db, OWNER, mara, PNG, null);
  const benPic = add(db, OWNER, ben, WEBP, null);
  const version = setPicture(db, OWNER, mara, { mime: 'image/png', bytes: PNG }, maraPic);
  const beforePicture = picture(db, OWNER, mara);
  expect(refusal(() => setPicture(db, OWNER, mara, { mime: 'image/jpeg', bytes: JPEG }, benPic))).toEqual({ message: 'Picture not found', status: 404 });
  expect(picture(db, OWNER, mara)).toEqual(beforePicture);
  expect(get(db, OWNER, mara)!.pictureVersion).toBe(version);
  expect(list(db, OWNER, mara).map((i) => [i.id, i.isPortrait])).toEqual([[maraPic, true]]);
  expect(list(db, OWNER, ben).map((i) => [i.id, i.isPortrait])).toEqual([[benPic, false]]);
});

test('removing the marked picture leaves the portrait and its version as they were', () => {
  const db = testDb();
  const id = create(db, OWNER, 'Mara');
  const pic = add(db, OWNER, id, PNG, null);
  const version = setPicture(db, OWNER, id, { mime: 'image/png', bytes: PNG }, pic);
  const before = picture(db, OWNER, id);
  remove(db, OWNER, id, pic);
  expect(list(db, OWNER, id)).toEqual([]);
  expect(picture(db, OWNER, id)).toEqual(before);
  expect(get(db, OWNER, id)!.pictureVersion).toBe(version);
});

test('deleting a character removes her gallery rows', () => {
  const db = testDb();
  const id = create(db, OWNER, 'Mara');
  const other = create(db, OWNER, 'Ben');
  add(db, OWNER, id, PNG, null);
  add(db, OWNER, id, WEBP, null);
  const kept = add(db, OWNER, other, PNG, null);
  removeCharacter(db, OWNER, id);
  expect(db.query('SELECT COUNT(*) AS n FROM character_gallery WHERE character_id = ?').get(id)).toEqual({ n: 0 });
  expect(list(db, OWNER, other).map((i) => i.id)).toEqual([kept]);
});
