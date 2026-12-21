import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { MIGRATIONS, migrate } from '../src/lib/server/db';

const version = (db: Database) => (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;

/** An in-memory database at the schema of migrations 1-4 (user_version 4) with a story, its active thread, a draft and one generation of each old kind. */
function buildV4Db(): Database {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 4));
  db.exec('PRAGMA user_version = 4');
  db.run("INSERT INTO characters (name) VALUES ('Mara')");
  db.run("INSERT INTO stories (title, generate_template, character_id) VALUES ('Alpha', 'tpl', 1)");
  db.run("INSERT INTO chapters (story_id, position, title, body, origin) VALUES (1, 1, 'One', 'body one', 'imported')");
  db.run("INSERT INTO threads (story_id, guide, question) VALUES (1, 'guide', 'q')");
  db.run("INSERT INTO drafts (thread_id, version, generated_text, guide_snapshot) VALUES (1, 1, 'gen', 'guide')");
  db.run("INSERT INTO generations (kind, thread_id, target_id, status, request_json, error, finished_at) VALUES ('brainstorm', 1, 1, 'done', '{\"a\":1}', NULL, datetime('now')), ('draft', 1, 1, 'error', '{}', 'boom', datetime('now'))");
  return db;
}

test('migration 5 keeps the generations rows, marks existing threads as next and adds the review tables', () => {
  const db = buildV4Db();
  const before = db.query('SELECT id, kind, thread_id, target_id, status, request_json, error, created_at, finished_at FROM generations ORDER BY id').all();
  migrate(db);
  expect(version(db)).toBe(24);
  expect(db.query('SELECT id, kind, thread_id, target_id, status, request_json, error, created_at, finished_at FROM generations ORDER BY id').all()).toEqual(before);
  expect(before.length).toBe(2);
  expect((db.query('SELECT kind FROM threads').get() as { kind: string }).kind).toBe('next');
  const names = db.query("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => (r as { name: string }).name);
  for (const t of ['draft_steps', 'checks', 'findings', 'rewrites', 'model_settings']) expect(names).toContain(t);
  expect(db.query("SELECT COUNT(*) AS n FROM model_settings WHERE role = 'editor'").get()).toEqual({ n: 0 });
  db.close();
});

test('migration 5 allows one active next thread per story and one active rework thread per chapter', () => {
  const db = buildV4Db();
  migrate(db);
  expect(() => db.run("INSERT INTO threads (story_id) VALUES (1)")).toThrow();
  db.run("INSERT INTO threads (story_id, kind, chapter_id) VALUES (1, 'rework', 1)");
  expect(() => db.run("INSERT INTO threads (story_id, kind, chapter_id) VALUES (1, 'rework', 1)")).toThrow();
  db.run("UPDATE threads SET archived_at = datetime('now') WHERE kind = 'rework'");
  db.run("INSERT INTO threads (story_id, kind, chapter_id) VALUES (1, 'rework', 1)");
  expect(() => db.run("INSERT INTO threads (story_id, kind) VALUES (1, 'other')")).toThrow();
  db.close();
});

test('migration 5 lets generations be of kind check and rewrite, and still refuses others', () => {
  const db = buildV4Db();
  migrate(db);
  for (const kind of ['check', 'rewrite']) db.run("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES (?, 1, 1, 'pending', '{}')", [kind]);
  expect(() => db.run("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES ('nope', 1, 1, 'pending', '{}')")).toThrow();
  db.close();
});

test('migration 5 keeps generations cascading from threads', () => {
  const db = buildV4Db();
  migrate(db);
  db.run('DELETE FROM threads WHERE id = 1');
  expect(db.query('SELECT COUNT(*) AS n FROM generations').get()).toEqual({ n: 0 });
  db.close();
});
