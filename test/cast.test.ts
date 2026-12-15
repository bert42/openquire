import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { castBlock, charName, fillCastText, povBlock } from '../src/lib/server/cast/block';
import { cast, castInputFor } from '../src/lib/server/cast/repo';
import * as castService from '../src/lib/server/cast/service';
import { createData } from '../src/lib/server/data';
import { UserError } from '../src/lib/server/errors';
import { characters } from '../src/lib/server/characters/repo';
import { stories } from '../src/lib/server/stories/repo';
import { testDb } from './helpers/db';

/** Inserts a character in the library and returns its id. */
function character(db: Database, name: string, over: { personality?: string; tags?: string[]; looks?: string; voice?: string } = {}): number {
  return Number(
    db
      .query('INSERT INTO characters (name, personality, looks, tags, voice) VALUES (?, ?, ?, ?, ?)')
      .run(name, over.personality ?? '', over.looks ?? '', JSON.stringify(over.tags ?? []), over.voice ?? '').lastInsertRowid,
  );
}

test('cast order, positions, adding twice and the library fields', () => {
  const db = testDb();
  const sid = stories.create(db, 1, { title: 'T', newCharacters: ['Mara'] });
  const mara = cast.list(db, sid)[0]!.characterId;
  const ben = character(db, 'Ben', { personality: 'A friend.', tags: ['kind', 'tired'], looks: 'Tall.', voice: 'low' });
  cast.add(db, sid, mara);
  cast.add(db, sid, ben);
  cast.add(db, sid, mara);
  const list = cast.list(db, sid);
  expect(list.map((m) => [m.characterId, m.name, m.position, m.layer])).toEqual([
    [mara, 'Mara', 1, ''],
    [ben, 'Ben', 2, ''],
  ]);
  expect(list[1]).toMatchObject({ personality: 'A friend.', tags: ['kind', 'tired'], looks: 'Tall.', voice: 'low', pictureVersion: 0 });
});

test('a layer is per story, and removing a member clears the point of view when it was that member', () => {
  const db = testDb();
  const s1 = stories.create(db, 1, { title: 'One', newCharacters: ['Mara'] });
  const s2 = stories.create(db, 1, { title: 'Two', newCharacters: ['Other'] });
  const mara = cast.list(db, s1)[0]!.characterId;
  const other = cast.list(db, s2)[0]!.characterId;
  cast.add(db, s1, mara);
  cast.add(db, s2, mara);
  cast.setLayer(db, s1, mara, 'The keeper here.');
  cast.setPov(db, s1, mara);
  expect(cast.list(db, s1)[0]!.layer).toBe('The keeper here.');
  expect(cast.list(db, s2)[0]!.layer).toBe('');
  expect(cast.pov(db, s1)).toBe(mara);
  cast.remove(db, s1, mara);
  expect(cast.list(db, s1)).toEqual([]);
  expect(cast.pov(db, s1)).toBeNull();
  expect(cast.list(db, s2).map((m) => m.characterId)).toEqual([other, mara]);
});

test('the point of view must be a cast member, and null is the narrator', () => {
  const db = testDb();
  const sid = stories.create(db, 1, { title: 'T', newCharacters: ['Mara'] });
  const mara = cast.list(db, sid)[0]!.characterId;
  cast.add(db, sid, mara);
  const stranger = character(db, 'Stranger');
  expect(() => cast.setPov(db, sid, stranger)).toThrow('is not in the cast');
  cast.setPov(db, sid, mara);
  expect(cast.pov(db, sid)).toBe(mara);
  cast.setPov(db, sid, null);
  expect(cast.pov(db, sid)).toBeNull();
});

test('castInputFor follows a library edit into every story and keeps layers per story', () => {
  const db = testDb();
  const s1 = stories.create(db, 1, { title: 'One', newCharacters: ['Mara'] });
  const s2 = stories.create(db, 1, { title: 'Two', newCharacters: ['Other'] });
  const mara = cast.list(db, s1)[0]!.characterId;
  cast.add(db, s1, mara);
  cast.add(db, s2, mara);
  cast.setLayer(db, s2, mara, 'Only here.');
  cast.setPov(db, s1, mara);
  characters.update(db, mara, { personality: 'Edited once.', looks: 'Tall, grey eyes.', tags: '["dry"]', voice: 'Quiet.' });
  const one = castInputFor(db, s1);
  const two = castInputFor(db, s2);
  expect(one).toEqual({ members: [{ name: 'Mara', tags: ['dry'], personality: 'Edited once.', looks: 'Tall, grey eyes.', voice: 'Quiet.', layer: '' }], povName: 'Mara' });
  expect(two).toEqual({
    members: [
      { name: 'Other', tags: [], personality: '', looks: '', voice: '', layer: '' },
      { name: 'Mara', tags: ['dry'], personality: 'Edited once.', looks: 'Tall, grey eyes.', voice: 'Quiet.', layer: 'Only here.' },
    ],
    povName: null,
  });
});

test('castBlock: empty, a bare name, and every present line in order', () => {
  expect(castBlock({ members: [], povName: null })).toBe('');
  expect(castBlock({ members: [{ name: 'Mara', tags: [], personality: '', looks: '', voice: '', layer: '' }], povName: null })).toBe('## Cast\n\n### Mara');
  expect(
    castBlock({
      members: [
        { name: 'Mara', tags: ['stubborn', 'dry'], personality: 'Keeper of the light.', looks: 'Tall, grey eyes.', voice: 'Clipped.', layer: 'Hiding something.' },
        { name: 'Ben', tags: [], personality: '', looks: '', voice: 'Low.', layer: '' },
      ],
      povName: null,
    }),
  ).toBe('## Cast\n\n### Mara\nTraits: stubborn, dry\nKeeper of the light.\nLooks: Tall, grey eyes.\nVoice: Clipped.\nIn this story: Hiding something.\n\n### Ben\nVoice: Low.');
});

test('castBlock leaves out an empty or whitespace Looks line', () => {
  expect(castBlock({ members: [{ name: 'Mara', tags: [], personality: '', looks: '', voice: '', layer: '' }], povName: null })).toBe('## Cast\n\n### Mara');
  expect(castBlock({ members: [{ name: 'Mara', tags: [], personality: '', looks: '  \n ', voice: 'Low.', layer: '' }], povName: null })).toBe('## Cast\n\n### Mara\nVoice: Low.');
});

test('fillCastText fills placeholders in Looks but never in the name', () => {
  const filled = fillCastText(
    { members: [{ name: '{{char}}', tags: ['{{user}}'], personality: '{{char}}', looks: '{{char}} is {{user}}', voice: '{{user}}', layer: '{{char}} here' }], povName: null },
    (text) => text.replaceAll('{{char}}', 'Mara').replaceAll('{{user}}', 'Bert'),
  );
  expect(filled.members[0]).toEqual({ name: '{{char}}', tags: ['Bert'], personality: 'Mara', looks: 'Mara is Bert', voice: 'Bert', layer: 'Mara here' });
});

test('povBlock and charName: the point-of-view member, else the first, else the protagonist', () => {
  const members = [
    { name: 'Mara', tags: [], personality: '', looks: '', voice: '', layer: '' },
    { name: 'Ben', tags: [], personality: '', looks: '', voice: '', layer: '' },
  ];
  expect(povBlock({ members, povName: null })).toBe('');
  expect(povBlock({ members, povName: 'Ben' })).toBe("## Point of view\nWrite from Ben's point of view: only what Ben perceives, thinks and knows.");
  expect(charName({ members, povName: 'Ben' })).toBe('Ben');
  expect(charName({ members, povName: null })).toBe('Mara');
  expect(charName({ members: [], povName: null })).toBe('the protagonist');
});

/** The refusal a call throws (fails the test when it does not throw a UserError). */
function refusal(fn: () => unknown): UserError {
  try {
    fn();
  } catch (e) {
    if (e instanceof UserError) return e;
    throw e;
  }
  throw new Error('expected a refusal');
}

test('the owner-checked cast: list with the point of view, add, layer, point of view and remove', () => {
  const db = testDb();
  const sid = stories.create(db, 1, { title: 'T', newCharacters: ['Mara'] });
  const mara = cast.list(db, sid)[0]!.characterId;
  const ben = character(db, 'Ben');
  expect(castService.list(db, 1, sid)).toMatchObject({ members: [{ characterId: mara, name: 'Mara' }], pov: null });
  castService.add(db, 1, sid, ben);
  castService.setLayer(db, 1, sid, ben, 'Older here.');
  castService.setPov(db, 1, sid, ben);
  const view = castService.list(db, 1, sid);
  expect(view.members.map((m) => [m.name, m.layer])).toEqual([
    ['Mara', ''],
    ['Ben', 'Older here.'],
  ]);
  expect(view.pov).toBe(ben);
  castService.setPov(db, 1, sid, null);
  expect(castService.list(db, 1, sid).pov).toBeNull();
  castService.remove(db, 1, sid, ben);
  expect(castService.list(db, 1, sid).members.map((m) => m.name)).toEqual(['Mara']);
});

test('the cast refuses another owner\'s story or character, and a layer or point of view for someone not in the cast', () => {
  const db = testDb();
  const sid = stories.create(db, 1, { title: 'T', newCharacters: ['Mara'] });
  const mara = cast.list(db, sid)[0]!.characterId;
  const foreignStory = stories.create(db, 2, { title: 'F', newCharacters: ['Else'] });
  const foreignChar = cast.list(db, foreignStory)[0]!.characterId;
  const loose = characters.create(db, 1, { name: 'Loose' });
  const cases: [() => unknown, UserError['status']][] = [
    [() => castService.list(db, 1, foreignStory), 404],
    [() => castService.add(db, 1, foreignStory, mara), 404],
    [() => castService.add(db, 1, sid, foreignChar), 404],
    [() => castService.add(db, 1, sid, 9999), 404],
    [() => castService.remove(db, 1, foreignStory, foreignChar), 404],
    [() => castService.remove(db, 1, sid, foreignChar), 404],
    [() => castService.setLayer(db, 1, foreignStory, foreignChar, 'x'), 404],
    [() => castService.setLayer(db, 1, sid, loose, 'x'), 404],
    [() => castService.setPov(db, 1, foreignStory, foreignChar), 404],
    [() => castService.setPov(db, 1, sid, loose), 400],
    [() => castService.setPov(db, 1, sid, foreignChar), 404],
  ];
  for (const [fn, status] of cases) expect(refusal(fn).status).toBe(status);
  expect(cast.list(db, foreignStory).map((m) => m.characterId)).toEqual([foreignChar]);
  expect(cast.list(db, sid).map((m) => m.characterId)).toEqual([mara]);
  expect(cast.pov(db, sid)).toBeNull();
});

test('the facade cast group wraps the owner-checked calls', async () => {
  const db = testDb();
  const d = createData(db, {});
  const sid = stories.create(db, 1, { title: 'T', newCharacters: ['Mara'] });
  const ben = character(db, 'Ben');
  await d.cast.add(1, sid, ben);
  await d.cast.setLayer(1, sid, ben, 'Here.');
  await d.cast.setPov(1, sid, ben);
  expect((await d.cast.list(1, sid)).members.map((m) => m.name)).toEqual(['Mara', 'Ben']);
  expect((await d.cast.list(1, sid)).pov).toBe(ben);
  await d.cast.remove(1, sid, ben);
  expect((await d.cast.list(1, sid)).pov).toBeNull();
  expect(await d.cast.list(2, sid).catch((e) => e)).toBeInstanceOf(UserError);
});
