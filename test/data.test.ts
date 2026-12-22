import { expect, test } from 'bun:test';
import { createData } from '../src/lib/server/data';
import { UserError } from '../src/lib/server/errors';
import { STARTERS } from '../src/lib/server/starters/index';
import { drafts } from '../src/lib/server/workbench/drafts';
import { testDb } from './helpers/db';

const data = () => createData(testDb(), {});

test('a created story round-trips and is invisible to another owner', async () => {
  const d = data();
  const id = await d.stories.create(1, { title: 'A tale', newCharacter: 'Ada' });
  expect((await d.stories.list(1)).map((s) => s.title)).toEqual(['A tale']);
  expect((await d.stories.get(1, id))?.title).toBe('A tale');
  expect(await d.stories.get(2, id)).toBeNull();
  expect(await d.stories.list(2)).toEqual([]);
});

test('user errors surface as rejections', async () => {
  const d = data();
  const err = await d.stories.create(1, { title: ' ' }).catch((e) => e);
  expect(err).toBeInstanceOf(UserError);
  expect(await d.workbench.ask(999).catch((e) => e)).toBeInstanceOf(UserError);
});

test('workbench state loads for the owner only', async () => {
  const d = data();
  const id = await d.stories.create(1, { title: 'A tale' });
  expect((await d.workbench.state(1, id))?.story.id).toBe(id);
  expect(await d.workbench.state(2, id)).toBeNull();
});

test('draftThread names the thread a draft belongs to, or null', async () => {
  const db = testDb();
  const d = createData(db, {});
  const storyId = await d.stories.create(1, { title: 'A tale' });
  const threadId = (await d.workbench.state(1, storyId))!.thread.id;
  const draft = drafts.create(db, threadId, 'a guide');
  expect(await d.workbench.draftThread(draft.id)).toBe(threadId);
  expect(await d.workbench.draftThread(draft.id + 1)).toBeNull();
});

test('characters.starterOffered follows OPENQUIRE_STARTERS; there is no unchecked getById', async () => {
  const mature = STARTERS.find((s) => s.rating === 'mature')!;
  const general = STARTERS.find((s) => s.rating === 'general')!;
  const all = data();
  const generalOnly = createData(testDb(), { OPENQUIRE_STARTERS: 'general' });
  expect(await all.characters.starterOffered(mature.slug)).toBe(true);
  expect(await generalOnly.characters.starterOffered(mature.slug)).toBe(false);
  expect(await generalOnly.characters.starterOffered(general.slug)).toBe(true);
  expect(await all.characters.starterOffered('nobody')).toBe(false);
  expect('getById' in all.characters).toBe(false);
});

test('every method of every namespace returns a Promise', async () => {
  const d = data();
  let n = 0;
  for (const [ns, members] of Object.entries(d)) {
    for (const [name, fn] of Object.entries(members as Record<string, unknown>)) {
      expect(typeof fn).toBe('function');
      let result: unknown;
      try {
        result = (fn as (...a: unknown[]) => unknown)();
      } catch (e) {
        throw new Error(`${ns}.${name} threw synchronously: ${e}`);
      }
      expect(result).toBeInstanceOf(Promise);
      await (result as Promise<unknown>).catch(() => {});
      n++;
    }
  }
  // + 1 pictures.defaultSceneStyle, + 5 the storyPictures group, + 1 stories.card, + 1 stories.remove, + 10 the castSuggestions group, + 4 the gallery methods, + 7 the summaries group, + 3 the storymap group
  expect(n).toBe(9 + 6 + 14 + 9 + 5 + 4 + 4 + 10 + 2 + 16 + 21 + 1 + 2 + 8 + 8 + 11 + 2 + 1 + 1 + 1 + 5 + 1 + 5 + 1 + 1 + 10 + 4 + 7 + 3);
});
