import { expect, test } from 'bun:test';
import { everything } from '../src/lib/server/export/everything';
import { add as addGalleryPicture } from '../src/lib/server/characters/gallery';
import { characters } from '../src/lib/server/characters/repo';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { testDb } from './helpers/db';

const dec = new TextDecoder();

test('stories get distinct safe names in creation order; the JSON leaves out a trashed chapter', () => {
  const db = testDb();
  const titles = ['The Same', 'The Same', '../../etc/passwd', '', '🐉🔥'];
  const ids = titles.map((title) => stories.create(db, 1, { title }));
  // someone else's story never shows
  stories.create(db, 2, { title: 'Not mine' });
  const [first] = ids;
  db.query('UPDATE stories SET premise = ?, notes = ? WHERE id = ?').run('A premise.', 'Some notes.', first!);
  const opening = chapters.add(db, first!, 'The first chapter.', 'imported').id;
  db.query("UPDATE chapters SET summary = 'It began.' WHERE id = ?").run(opening);
  const facts = { tension: 6, mood: 'tense', place: 'Harrow Vale', event: 'She left.', people: ['Jorren'] };
  db.query("UPDATE chapters SET map_facts = ?, map_of = 'fp' WHERE id = ?").run(JSON.stringify(facts), opening);
  db.query("UPDATE stories SET banned_phrases = 'ozone\n\na tapestry of\nOzone'").run();
  const trashed = chapters.add(db, first!, 'Gone to the trash.', 'imported').id;
  const third = chapters.add(db, first!, 'The third chapter.', 'imported').id;
  db.query('UPDATE stories SET map_themes = ? WHERE id = ?').run(
    JSON.stringify([
      { name: 'Leaving', fromId: opening, toId: third },
      { name: 'Gone', fromId: trashed, toId: third },
    ]),
    first!,
  );
  chapters.remove(db, trashed);
  db.query('INSERT INTO plan_chapters (story_id, position, title, beats) VALUES (?, 1, ?, ?)').run(first!, 'Later', 'A beat.');

  const files = everything(db, 1);
  const names = files.map((f) => f.name);
  expect(names).toEqual([
    'stories/1-the-same.html',
    'stories/1-the-same.json',
    'stories/2-the-same.html',
    'stories/2-the-same.json',
    'stories/3-etc-passwd.html',
    'stories/3-etc-passwd.json',
    'stories/4-untitled.html',
    'stories/4-untitled.json',
    'stories/5-story.html',
    'stories/5-story.json',
    'characters.json',
  ]);
  expect(new Set(names).size).toBe(names.length);
  for (const n of names) expect(n).toMatch(/^[a-z0-9.-]+(\/[a-z0-9.-]+)?$/);

  const story = JSON.parse(dec.decode(files[1]!.data));
  const live = chapters.list(db, first!);
  expect(story).toEqual({
    title: 'The Same',
    premise: 'A premise.',
    notes: 'Some notes.',
    bannedPhrases: ['ozone', 'a tapestry of'],
    chapters: live.map((c) => ({ title: c.title, body: c.body, summary: c.summary, map: c.id === opening ? facts : null })),
    mapThemes: [{ name: 'Leaving', from: 1, to: 2 }],
    mapCircle: null,
    plannedChapters: [{ title: 'Later', beats: 'A beat.' }],
    picture: null,
  });
  expect(story.chapters.map((c: { body: string }) => c.body)).toEqual(['The first chapter.', 'The third chapter.']);
  expect(story.chapters.map((c: { summary: string }) => c.summary)).toEqual(['It began.', '']);
  expect(dec.decode(files[0]!.data)).toContain('The third chapter.');
  expect(dec.decode(files[0]!.data)).not.toContain('Gone to the trash.');
});

test('characters.json holds no picture bytes; a portrait gets its own file with the right extension', () => {
  const db = testDb();
  const mara = characters.create(db, 1, { name: 'Mara Vell', personality: 'Bold.', tags: ['hero'] });
  const ione = characters.create(db, 1, { name: 'Ione' });
  characters.create(db, 2, { name: 'Not mine' });
  const bytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 5, 6, 7, 8]);
  db.query("INSERT INTO character_pictures (character_id, mime, bytes) VALUES (?, 'image/webp', ?)").run(mara, bytes);
  db.query("INSERT INTO character_pictures (character_id, mime, bytes) VALUES (?, 'image/jpeg', ?)").run(ione, new Uint8Array([0xff, 0xd8, 0xff]));

  const files = everything(db, 1);
  expect(files.map((f) => f.name)).toEqual(['characters.json', `characters/${mara}-mara-vell.webp`, `characters/${ione}-ione.jpg`]);
  const json = dec.decode(files[0]!.data);
  const list = JSON.parse(json) as Record<string, unknown>[];
  expect(list.map((c) => c.name)).toEqual(['Mara Vell', 'Ione']);
  expect(list[0]).toMatchObject({ id: mara, name: 'Mara Vell', personality: 'Bold.', tags: ['hero'], picture: `characters/${mara}-mara-vell.webp` });
  for (const c of list) expect(Object.keys(c)).not.toContain('bytes');
  // fields by name: no owner, no internal columns
  for (const c of list) expect(Object.keys(c).sort()).toEqual(['created_at', 'gallery', 'id', 'looks', 'name', 'personality', 'picture', 'tags', 'updated_at', 'voice']);
  for (const c of list) expect(c.gallery).toEqual([]);
  expect(json).not.toContain('UklGR');
  expect(Buffer.from(files[1]!.data).equals(Buffer.from(bytes))).toBe(true);
});

test('a character with two gallery pictures exports both view pictures in id order and lists them; thumbs are left out', () => {
  const db = testDb();
  const mara = characters.create(db, 1, { name: 'Mara Vell' });
  characters.create(db, 2, { name: 'Not mine' });
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 4, 5]);
  const thumb = new Uint8Array([0x52, 0x49, 0x46, 0x46, 9, 9, 9, 9, 0x57, 0x45, 0x42, 0x50, 6, 7]);
  const first = addGalleryPicture(db, 1, mara, png, thumb);
  const second = addGalleryPicture(db, 1, mara, webp, null);

  const files = everything(db, 1);
  const first1 = `characters/${mara}-mara-vell-gallery/${first}.png`;
  const second2 = `characters/${mara}-mara-vell-gallery/${second}.webp`;
  expect(files.map((f) => f.name)).toEqual(['characters.json', first1, second2]);
  const list = JSON.parse(dec.decode(files[0]!.data)) as { id: number; gallery: string[]; picture: string | null }[];
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({ id: mara, picture: null, gallery: [first1, second2] });
  expect(Buffer.from(files[1]!.data).equals(Buffer.from(png))).toBe(true);
  expect(Buffer.from(files[2]!.data).equals(Buffer.from(webp))).toBe(true);
  // no thumb was exported anywhere
  expect(files.some((f) => Buffer.from(f.data).equals(Buffer.from(thumb)))).toBe(false);
});
