import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';

const version = (db: Database) => (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;

const COLUMNS = 'id, kind, thread_id, story_id, target_id, status, request_json, error, created_at, finished_at';

/** An in-memory database at version 12 with a character, a thread-scoped and a story-scoped generation. */
function buildV12Db(): { db: Database; storyId: number; threadId: number; characterId: number } {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 12));
  db.exec('PRAGMA user_version = 12');
  db.query("INSERT INTO stories (title, generate_template) VALUES ('T', 'g')").run();
  const storyId = (db.query('SELECT id FROM stories').get() as { id: number }).id;
  db.query('INSERT INTO threads (story_id) VALUES (?)').run(storyId);
  const threadId = (db.query('SELECT id FROM threads').get() as { id: number }).id;
  db.query(
    "INSERT INTO generations (kind, thread_id, target_id, status, request_json, error, created_at, finished_at) VALUES ('draft', ?, 7, 'done', '{\"a\":1}', NULL, '2026-01-01 00:00:00', '2026-01-01 00:00:01')",
  ).run(threadId);
  db.query(
    "INSERT INTO generations (kind, story_id, target_id, status, request_json, error, created_at, finished_at) VALUES ('notes', ?, 9, 'error', '{\"b\":2}', 'boom', '2026-01-02 00:00:00', '2026-01-02 00:00:01')",
  ).run(storyId);
  db.query("INSERT INTO characters (owner_id, name) VALUES (1, 'Ilse')").run();
  const characterId = (db.query('SELECT id FROM characters').get() as { id: number }).id;
  return { db, storyId, threadId, characterId };
}

test('migration 13 rebuilds generations with the owner scope and keeps every row column for column', () => {
  const { db } = buildV12Db();
  const before = db.query(`SELECT ${COLUMNS} FROM generations ORDER BY id`).all();

  migrate(db, MIGRATIONS.slice(0, 13));

  expect(version(db)).toBe(13);
  expect(db.query(`SELECT ${COLUMNS} FROM generations ORDER BY id`).all()).toEqual(before);
  expect(db.query('SELECT owner_id FROM generations ORDER BY id').all()).toEqual([{ owner_id: null }, { owner_id: null }]);
  expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  db.close();
});

test('a generation needs exactly one scope: two or none are refused', () => {
  const { db, storyId, threadId } = buildV12Db();
  migrate(db, MIGRATIONS.slice(0, 13));

  expect(() =>
    db.query("INSERT INTO generations (kind, thread_id, story_id, target_id, status, request_json) VALUES ('draft', ?, ?, 1, 'done', '{}')").run(threadId, storyId),
  ).toThrow();
  expect(() => db.query("INSERT INTO generations (kind, target_id, status, request_json) VALUES ('draft', 1, 'done', '{}')").run()).toThrow();
  expect((db.query('SELECT COUNT(*) AS n FROM generations').get() as { n: number }).n).toBe(2);
  db.close();
});

test('a sheet generation belongs to the owner, and a draft follows its character', () => {
  const { db, characterId } = buildV12Db();
  migrate(db, MIGRATIONS.slice(0, 13));

  const draftId = Number(
    db.query("INSERT INTO character_drafts (owner_id, character_id, description) VALUES (1, ?, 'Tall, grey eyes.')").run(characterId).lastInsertRowid,
  );
  expect(() =>
    db.query("INSERT INTO generations (kind, owner_id, target_id, status, request_json) VALUES ('sheet', 1, ?, 'pending', '{}')").run(draftId),
  ).not.toThrow();

  db.query('DELETE FROM characters WHERE id = ?').run(characterId);
  expect(db.query('SELECT COUNT(*) AS n FROM character_drafts WHERE id = ?').get(draftId)).toEqual({ n: 0 });
  expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  db.close();
});
