import { expect, setSystemTime, test } from 'bun:test';
import { cast } from '../src/lib/server/cast/repo';
import { characters } from '../src/lib/server/characters/repo';
import { add as addGallery, list as galleryList } from '../src/lib/server/characters/gallery';
import { allTags, addStarter, create, get, importCard, list, picture, remove, saveField, setPicture, setTags } from '../src/lib/server/characters/service';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import { STARTERS } from '../src/lib/server/starters/index';
import { stories } from '../src/lib/server/stories/repo';
import { testDb } from './helpers/db';

const OWNER = LOCAL_OWNER_ID;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const card = (data: object) => new TextEncoder().encode(JSON.stringify(data));

test('list, get and create are owner-scoped, and a blank name is refused', () => {
  const db = testDb();
  const mara = create(db, OWNER, '  Mara  ');
  const foreign = create(db, OWNER + 1, 'Foreign');
  expect(mara).toBeGreaterThan(0);
  expect(list(db, OWNER).map((c) => [c.id, c.name, c.tags, c.pictureVersion, c.stories])).toEqual([[mara, 'Mara', [], 0, []]]);
  expect(list(db, OWNER + 1).map((c) => c.id)).toEqual([foreign]);
  expect(get(db, OWNER, mara)).toMatchObject({ id: mara, name: 'Mara', personality: '', voice: '', tags: [], pictureVersion: 0, stories: [] });
  expect(get(db, OWNER, foreign)).toBeNull();
  expect(get(db, OWNER + 1, mara)).toBeNull();
  expect(() => create(db, OWNER, '   ')).toThrow('A character needs a name.');
});

test('saveField saves name, personality, looks and voice; a blank name is refused and someone else cannot save', () => {
  const db = testDb();
  const id = create(db, OWNER, 'Mara');
  saveField(db, OWNER, id, 'name', '  Mara Vale ');
  saveField(db, OWNER, id, 'personality', 'Keeper of the light.');
  saveField(db, OWNER, id, 'looks', 'Tall, grey eyes.');
  saveField(db, OWNER, id, 'voice', 'Clipped.');
  expect(get(db, OWNER, id)).toMatchObject({ name: 'Mara Vale', personality: 'Keeper of the light.', looks: 'Tall, grey eyes.', voice: 'Clipped.' });
  expect(() => saveField(db, OWNER, id, 'name', '   ')).toThrow('A character needs a name.');
  expect(() => saveField(db, OWNER + 1, id, 'name', 'Mine')).toThrow('Character not found');
});

test('adding a starter copies its Looks', () => {
  const db = testDb();
  const starter = STARTERS[0]!;
  const id = addStarter(db, OWNER, starter, null);
  expect(get(db, OWNER, id)!.looks).toBe(starter.looks);
});

test('tags are trimmed, deduplicated ignoring case, limited to 12 and 30 characters', () => {  const db = testDb();
  const id = create(db, OWNER, 'Mara');
  expect(setTags(db, OWNER, id, ['  Stubborn ', 'stubborn', '', 'Dry', '  dry  '])).toEqual(['Stubborn', 'Dry']);
  expect(get(db, OWNER, id)!.tags).toEqual(['Stubborn', 'Dry']);
  const thirteen = Array.from({ length: 13 }, (_, i) => `tag ${i}`);
  expect(() => setTags(db, OWNER, id, thirteen)).toThrow('A character can have 12 tags at most.');
  expect(() => setTags(db, OWNER, id, ['x'.repeat(31)])).toThrow('A tag can be 30 characters at most.');
  create(db, OWNER, 'Ben');
  setTags(db, OWNER, list(db, OWNER).find((c) => c.name === 'Ben')!.id, ['kind', 'Dry']);
  create(db, OWNER + 1, 'Foreign');
  setTags(db, OWNER + 1, list(db, OWNER + 1)[0]!.id, ['elsewhere']);
  expect(allTags(db, OWNER)).toEqual(['Dry', 'kind', 'Stubborn']);
});

test('a picture is detected by its bytes, limited to 5 MB, owner-checked, versioned and removable', () => {
  const db = testDb();
  const id = create(db, OWNER, 'Mara');
  const first = setPicture(db, OWNER, id, { mime: 'image/png', bytes: PNG });
  expect(first).toBeGreaterThan(0);
  expect(picture(db, OWNER, id)).toEqual({ mime: 'image/png', bytes: PNG });
  expect(get(db, OWNER, id)!.pictureVersion).toBe(first);
  expect(setPicture(db, OWNER, id, { mime: 'image/jpeg', bytes: PNG })).toBe(first + 1);
  expect(picture(db, OWNER, id)!.mime).toBe('image/png'); // the type came from the bytes, not the claim
  // a GIF, a text file claimed as PNG, and a JPEG signature all decide by content
  expect(() => setPicture(db, OWNER, id, { mime: 'image/png', bytes: new TextEncoder().encode('GIF89a not really') })).toThrow('A picture must be a PNG, JPEG or WebP image.');
  expect(() => setPicture(db, OWNER, id, { mime: 'image/png', bytes: new TextEncoder().encode('just text') })).toThrow('A picture must be a PNG, JPEG or WebP image.');
  const tooBig = new Uint8Array(5 * 1024 * 1024 + 1);
  tooBig.set(PNG);
  expect(() => setPicture(db, OWNER, id, { mime: 'image/png', bytes: tooBig })).toThrow('A picture can be 5 MB at most.');
  expect(picture(db, OWNER, id)!.bytes).toEqual(PNG);
  // someone else's character: refused and nothing stored
  expect(() => setPicture(db, OWNER + 1, id, { mime: 'image/png', bytes: PNG })).toThrow('Character not found');
  expect(picture(db, OWNER + 1, id)).toBeNull();
  expect(setPicture(db, OWNER, id, null)).toBe(0);
  expect(picture(db, OWNER, id)).toBeNull();
  expect(get(db, OWNER, id)!.pictureVersion).toBe(0);
});

test('a portrait set without a gallery id clears every gallery mark', () => {
  const db = testDb();
  const id = create(db, OWNER, 'Mara');
  const pic = addGallery(db, OWNER, id, PNG, null);
  setPicture(db, OWNER, id, { mime: 'image/png', bytes: PNG }, pic);
  expect(galleryList(db, OWNER, id)[0]!.isPortrait).toBe(true);
  setPicture(db, OWNER, id, { mime: 'image/png', bytes: PNG });
  expect(galleryList(db, OWNER, id)[0]!.isPortrait).toBe(false);
  setPicture(db, OWNER, id, { mime: 'image/png', bytes: PNG }, pic);
  setPicture(db, OWNER, id, null);
  expect(galleryList(db, OWNER, id)[0]!.isPortrait).toBe(false);
});

test('list never selects picture bytes, even for a large stored picture', () => {
  const db = testDb();
  const id = create(db, OWNER, 'Mara');
  db.query('INSERT INTO character_pictures (character_id, mime, bytes) VALUES (?, ?, ?)').run(id, 'image/png', new Uint8Array(6 * 1024 * 1024));
  const [c] = list(db, OWNER);
  expect(Object.keys(c!).sort()).toEqual(['id', 'name', 'pictureVersion', 'stories', 'tags']);
  expect(JSON.stringify(c).length).toBeLessThan(500);
});

test('removing a point-of-view character leaves the story on the narrator and keeps its chapters', () => {
  const db = testDb();
  const sid = stories.create(db, OWNER, { title: 'The Ledger', newCharacters: ['Mara'] });
  const mara = cast.list(db, sid)[0]!.characterId;
  const ben = create(db, OWNER, 'Ben');
  cast.add(db, sid, ben);
  cast.setPov(db, sid, ben);
  db.query("INSERT INTO chapters (story_id, position, title, body, origin) VALUES (?, 1, 'One', 'Body', 'imported')").run(sid);
  remove(db, OWNER, ben);
  expect(cast.pov(db, sid)).toBeNull();
  expect(cast.list(db, sid).map((m) => m.characterId)).toEqual([mara]);
  expect(db.query('SELECT COUNT(*) AS n FROM chapters WHERE story_id = ?').get(sid)).toEqual({ n: 1 });
});

test('removing a character takes her out of every cast; the stories keep their other members, or no cast, and nothing else is created', () => {
  const db = testDb();
  const sid = stories.create(db, OWNER, { title: 'T', newCharacters: ['Mara'] });
  const mara = cast.list(db, sid)[0]!.characterId;
  const ben = create(db, OWNER, 'Ben');
  cast.add(db, sid, ben);
  const other = stories.create(db, OWNER, { title: 'U', cast: [mara] });
  remove(db, OWNER, mara);
  expect(cast.list(db, sid).map((m) => m.characterId)).toEqual([ben]);
  expect(cast.list(db, other)).toEqual([]);
  remove(db, OWNER, ben);
  expect(cast.list(db, sid)).toEqual([]);
  expect(db.query('SELECT COUNT(*) AS n FROM characters').get()).toEqual({ n: 0 });
  expect(stories.list(db, OWNER).map((s) => s.title).sort()).toEqual(['T', 'U']);
});

test('a card import keeps Personality, reports a dropped system prompt and can join a story', () => {
  const db = testDb();
  const sid = stories.create(db, OWNER, { title: 'T', newCharacters: ['Mara'] });
  const withPrompt = importCard(db, OWNER, card({ name: 'Nova', description: 'A pilot.', system_prompt: 'Answer as Nova.' }), null, sid);
  expect(withPrompt.droppedSystemPrompt).toBe(true);
  expect(get(db, OWNER, withPrompt.id)).toMatchObject({ name: 'Nova', personality: 'A pilot.', tags: [], stories: [{ id: sid, title: 'T' }] });
  expect(cast.list(db, sid).map((m) => m.name)).toEqual(['Mara', 'Nova']);
  const withoutPrompt = importCard(db, OWNER, card({ data: { name: 'Iris', description: 'A cook.' } }), { mime: 'image/png', bytes: PNG });
  expect(withoutPrompt.droppedSystemPrompt).toBe(false);
  expect(picture(db, OWNER, withoutPrompt.id)!.bytes).toEqual(PNG);
  const foreignStory = stories.create(db, OWNER + 1, { title: 'Foreign', newCharacters: ['Else'] });
  expect(() => importCard(db, OWNER, card({ name: 'X' }), null, foreignStory)).toThrow('Story not found');
  expect(() => importCard(db, OWNER, new TextEncoder().encode('not json'), null)).toThrow('Could not read the card');
});

test('a picture version never repeats: not after a removal, nor for a new character with a deleted one\'s id', () => {
  const db = testDb();
  try {
    setSystemTime(new Date('2026-12-01T10:00:00Z'));
    const id = create(db, OWNER, 'Mara');
    const first = setPicture(db, OWNER, id, { mime: 'image/png', bytes: PNG });
    setSystemTime(new Date('2026-12-01T10:00:05Z'));
    expect(setPicture(db, OWNER, id, null)).toBe(0);
    setSystemTime(new Date('2026-12-01T10:00:09Z'));
    const second = setPicture(db, OWNER, id, { mime: 'image/png', bytes: PNG });
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(0);
    expect(second).not.toBe(first);
    // the deleted character's id is given to the next one; its picture URL must not be the old one's
    remove(db, OWNER, id);
    setSystemTime(new Date('2026-12-01T10:01:00Z'));
    const again = create(db, OWNER, 'Ben');
    expect(again).toBe(id);
    const third = setPicture(db, OWNER, again, { mime: 'image/png', bytes: PNG });
    expect(third).toBeGreaterThan(0);
    expect(third).not.toBe(second);
  } finally {
    setSystemTime();
  }
});

test('a card import whose picture is refused leaves no character and no cast row', () => {
  const db = testDb();
  const sid = stories.create(db, OWNER, { title: 'T', newCharacters: ['Mara'] });
  expect(() => importCard(db, OWNER, card({ name: 'Nova', description: 'A pilot.' }), { mime: 'image/png', bytes: new TextEncoder().encode('not an image') }, sid)).toThrow(
    'A picture must be a PNG, JPEG or WebP image.',
  );
  expect(list(db, OWNER).map((c) => c.name)).toEqual(['Mara']);
  expect(cast.list(db, sid).map((m) => m.name)).toEqual(['Mara']);
});

test('two uploads in the same instant still get different picture versions', () => {
  setSystemTime(new Date('2026-12-02T08:00:00Z'));
  try {
    const d = testDb();
    const id = create(d, 1, 'Twice');
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const first = setPicture(d, 1, id, { mime: 'image/png', bytes: png });
    setPicture(d, 1, id, null);
    const second = setPicture(d, 1, id, { mime: 'image/png', bytes: png });
    expect(second).not.toBe(first);
    expect(second).toBeGreaterThan(0);
  } finally {
    setSystemTime();
  }
});


/** The refusal of a character name, as the user sees it. */
const taken = (name: string) => `A character named "${name}" already exists.`;

/** The UserError a call throws, or null. */
function refusal(fn: () => unknown): UserError | null {
  try {
    fn();
  } catch (e) {
    if (e instanceof UserError) return e;
    throw e;
  }
  return null;
}

test('create refuses a name the user already has, in any case and spacing, but not another owner\'s', () => {
  const db = testDb();
  create(db, OWNER, 'Mara Quill');
  expect(create(db, OWNER, 'Ewan Hale')).toBeGreaterThan(0);
  const e = refusal(() => create(db, OWNER, '  mara   QUILL '));
  expect(e?.message).toBe(taken('mara   QUILL'));
  expect(e?.status).toBe(409);
  expect(list(db, OWNER).map((c) => c.name)).toEqual(['Ewan Hale', 'Mara Quill']);
  expect(create(db, OWNER + 1, 'Mara Quill')).toBeGreaterThan(0);
});

test('renaming refuses another character\'s name but allows her own name with a changed case', () => {
  const db = testDb();
  const mara = create(db, OWNER, 'Mara Quill');
  const ewan = create(db, OWNER, 'Ewan Hale');
  create(db, OWNER + 1, 'Ivo Brand');
  saveField(db, OWNER, mara, 'name', ' MARA  quill ');
  expect(get(db, OWNER, mara)!.name).toBe('MARA  quill');
  const e = refusal(() => saveField(db, OWNER, ewan, 'name', 'mara quill'));
  expect([e?.message, e?.status]).toEqual([taken('mara quill'), 409]);
  expect(get(db, OWNER, ewan)!.name).toBe('Ewan Hale');
  saveField(db, OWNER, ewan, 'name', 'Ivo Brand');
  expect(get(db, OWNER, ewan)!.name).toBe('Ivo Brand');
});

test('old duplicates keep working: other fields save, her own name saves, she can be deleted', () => {
  const db = testDb();
  const a = characters.create(db, OWNER, { name: 'Mara Quill' });
  const b = characters.create(db, OWNER, { name: 'mara quill' });
  saveField(db, OWNER, b, 'personality', 'Quiet.');
  setTags(db, OWNER, b, ['dry']);
  expect(get(db, OWNER, b)).toMatchObject({ personality: 'Quiet.', tags: ['dry'] });
  expect(refusal(() => saveField(db, OWNER, b, 'name', 'mara quill'))?.message).toBe(taken('mara quill'));
  saveField(db, OWNER, b, 'name', 'Mara Quill the Younger');
  remove(db, OWNER, a);
  expect(list(db, OWNER).map((c) => c.name)).toEqual(['Mara Quill the Younger']);
});

test('a card import refuses a name the user already has and leaves nothing behind', () => {
  const db = testDb();
  create(db, OWNER, 'Mara Quill');
  const story = stories.create(db, OWNER, { title: 'T' });
  const e = refusal(() => importCard(db, OWNER, card({ name: ' MARA QUILL ', description: 'x' }), { mime: 'image/png', bytes: PNG }, story));
  expect([e?.message, e?.status]).toEqual([taken('MARA QUILL'), 409]);
  expect(list(db, OWNER)).toHaveLength(1);
  expect(cast.list(db, story)).toEqual([]);
  expect(importCard(db, OWNER, card({ name: 'Ewan Hale', description: 'x' }), null).id).toBeGreaterThan(0);
  expect(importCard(db, OWNER + 1, card({ name: 'Mara Quill', description: 'x' }), null).id).toBeGreaterThan(0);
});
