import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';

const version = (db: Database) => (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;

/** An in-memory database at the schema of migrations 1-6 (user_version 6) with a story, its thread and one generation of each old kind. */
function buildV6Db(): Database {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 6));
  db.exec('PRAGMA user_version = 6');
  db.run("INSERT INTO characters (name) VALUES ('Mara')");
  db.run("INSERT INTO stories (title, generate_template, character_id) VALUES ('Alpha', 'tpl', 1)");
  db.run("INSERT INTO chapters (story_id, position, title, body, origin) VALUES (1, 1, 'One', 'body one', 'imported')");
  db.run("INSERT INTO threads (story_id) VALUES (1)");
  db.run("INSERT INTO drafts (thread_id, version, guide_snapshot) VALUES (1, 1, 'guide')");
  db.run(
    "INSERT INTO generations (kind, thread_id, target_id, status, request_json, error) VALUES " +
      "('brainstorm', 1, 1, 'done', '{}', NULL), ('draft', 1, 1, 'done', '{}', NULL), ('check', 1, 1, 'error', '{}', 'boom'), ('rewrite', 1, 1, 'aborted', '{}', NULL)",
  );
  return db;
}

test('migration 7 keeps the old generation rows, with no story, and adds the notes tables', () => {
  const db = buildV6Db();
  const cols = 'id, kind, thread_id, target_id, status, request_json, error, created_at, finished_at';
  const before = db.query(`SELECT ${cols} FROM generations ORDER BY id`).all();
  migrate(db);
  expect(version(db)).toBe(23);
  expect(db.query(`SELECT ${cols} FROM generations ORDER BY id`).all()).toEqual(before);
  expect(db.query('SELECT story_id FROM generations ORDER BY id').all()).toEqual([{ story_id: null }, { story_id: null }, { story_id: null }, { story_id: null }]);
  const names = db.query("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => (r as { name: string }).name);
  for (const t of ['notes_snapshots', 'notes_runs', 'notes_suggestions']) expect(names).toContain(t);
  db.close();
});

test('migration 7 refuses a generation that belongs to both a thread and a story, or to neither', () => {
  const db = buildV6Db();
  migrate(db);
  db.run("INSERT INTO generations (kind, thread_id, story_id, target_id, status, request_json) VALUES ('notes', NULL, 1, 1, 'pending', '{}')");
  db.run("INSERT INTO generations (kind, thread_id, story_id, target_id, status, request_json) VALUES ('brainstorm', 1, NULL, 1, 'pending', '{}')");
  expect(() => db.run("INSERT INTO generations (kind, thread_id, story_id, target_id, status, request_json) VALUES ('brainstorm', 1, 1, 1, 'pending', '{}')")).toThrow();
  expect(() => db.run("INSERT INTO generations (kind, thread_id, story_id, target_id, status, request_json) VALUES ('notes', NULL, NULL, 1, 'pending', '{}')")).toThrow();
  db.close();
});

test('migration 7 lets a notes suggestion be add, replace or remove, and nothing else', () => {
  const db = buildV6Db();
  migrate(db);
  db.run("INSERT INTO notes_runs (story_id, kind) VALUES (1, 'distill')");
  for (const op of ['add', 'replace', 'remove']) db.run('INSERT INTO notes_suggestions (run_id, seq, op) VALUES (1, ?, ?)', [1, op]);
  expect(() => db.run("INSERT INTO notes_suggestions (run_id, seq, op) VALUES (1, 9, 'move')")).toThrow();
  db.close();
});

test('migration 7 cascades notes rows from their story, and a deleted chapter leaves the run', () => {
  const db = buildV6Db();
  migrate(db);
  db.run("INSERT INTO notes_snapshots (story_id, notes, reason) VALUES (1, 'n', 'suggestions')");
  db.run("INSERT INTO notes_runs (story_id, kind, chapter_id, snapshot_id) VALUES (1, 'chapter', 1, 1)");
  db.run("INSERT INTO notes_suggestions (run_id, seq, op) VALUES (1, 1, 'add'), (1, 2, 'remove')");
  db.run('DELETE FROM chapters WHERE id = 1');
  expect(db.query('SELECT chapter_id FROM notes_runs').get()).toEqual({ chapter_id: null });
  db.run('DELETE FROM notes_snapshots WHERE id = 1');
  expect(db.query('SELECT snapshot_id FROM notes_runs').get()).toEqual({ snapshot_id: null });
  db.run('DELETE FROM stories WHERE id = 1');
  expect(db.query('SELECT COUNT(*) AS n FROM notes_runs').get()).toEqual({ n: 0 });
  expect(db.query('SELECT COUNT(*) AS n FROM notes_suggestions').get()).toEqual({ n: 0 });
  db.close();
});
