import { expect, test } from 'bun:test';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import { createStory, deleteStory } from '../src/lib/server/services';
import { characters } from '../src/lib/server/characters/repo';
import { stories } from '../src/lib/server/stories/repo';
import { testDb } from './helpers/db';

const OWNER = LOCAL_OWNER_ID;
const count = (db: ReturnType<typeof testDb>, table: string) => (db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

test('deleteStory removes the story with its chapters and cast rows; the characters and other stories stay', () => {
  const db = testDb();
  const mara = characters.create(db, OWNER, { name: 'Mara' });
  const gone = createStory(db, OWNER, { title: 'Gone', characters: [String(mara)] });
  const kept = createStory(db, OWNER, { title: 'Kept', characters: [String(mara)] });
  db.query("INSERT INTO chapters (story_id, position, title, body, origin) VALUES (?, 1, 'One', '# One\n\nText', 'imported')").run(gone);
  db.query("INSERT INTO chapters (story_id, position, title, body, origin) VALUES (?, 1, 'Other', '# Other\n\nText', 'imported')").run(kept);

  deleteStory(db, OWNER, gone);

  expect(stories.get(db, OWNER, gone)).toBeNull();
  expect(stories.get(db, OWNER, kept)).not.toBeNull();
  expect(count(db, 'chapters')).toBe(1);
  expect((db.query('SELECT COUNT(*) AS n FROM story_characters WHERE story_id = ?').get(gone) as { n: number }).n).toBe(0);
  expect(characters.owned(db, OWNER, mara)).not.toBeNull();
  expect((db.query('PRAGMA foreign_key_check').all() as unknown[]).length).toBe(0);
});

test('deleteStory answers 404 for a story that is not there or not the user\'s, and deletes nothing', () => {
  const db = testDb();
  const id = createStory(db, OWNER, { title: 'Mine' });
  for (const call of [() => deleteStory(db, OWNER, 9999), () => deleteStory(db, OWNER + 1, id)]) {
    let err: unknown;
    try {
      call();
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(UserError);
    expect((err as UserError).status).toBe(404);
  }
  expect(stories.get(db, OWNER, id)).not.toBeNull();
});

test('deleteStory is refused while a run of the story is pending, and works once it has ended', () => {
  const db = testDb();
  const id = createStory(db, OWNER, { title: 'Busy' });
  const g = db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json) VALUES ('scene', ?, 1, 'pending', '{}')").run(id);
  let err: unknown;
  try {
    deleteStory(db, OWNER, id);
  } catch (e) {
    err = e;
  }
  expect((err as UserError).status).toBe(409);
  expect((err as UserError).message).toBe('The model is still working on this story. Stop it or wait until it is done, then delete the story.');
  expect(stories.get(db, OWNER, id)).not.toBeNull();
  db.query("UPDATE generations SET status = 'done' WHERE id = ?").run(Number(g.lastInsertRowid));
  deleteStory(db, OWNER, id);
  expect(stories.get(db, OWNER, id)).toBeNull();
  expect(count(db, 'generations')).toBe(0);
});
