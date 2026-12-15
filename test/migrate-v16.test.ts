import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';

const version = (db: Database) => (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;

/** The row count of every table that existed before migration 16. */
function oldCounts(db: Database, tables: string[]): Record<string, number> {
  return Object.fromEntries(tables.map((t) => [t, (db.query(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n]));
}

const oldTables = (db: Database) =>
  (db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('plan_chapters','plan_runs','plan_directions') ORDER BY name").all() as { name: string }[]).map((r) => r.name);

/** An in-memory database at version 15 with a story, a thread, a notes run and a generation of each scope. */
function buildV15Db(): Database {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 15));
  db.exec('PRAGMA user_version = 15');
  db.query("INSERT INTO stories (id, title, generate_template, owner_id) VALUES (1, 'Fog', 'Write {n}.', 1)").run();
  db.query('INSERT INTO threads (story_id) VALUES (1)').run();
  db.query("INSERT INTO notes_runs (id, story_id, kind) VALUES (1, 1, 'distill')").run();
  const add = db.query('INSERT INTO generations (id, kind, thread_id, story_id, owner_id, target_id, status, request_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  add.run(1, 'draft', 1, null, null, 1, 'done', '{"a":1}');
  add.run(2, 'notes', null, 1, null, 1, 'done', '{"b":2}');
  add.run(3, 'sheet', null, null, 1, 1, 'done', '{"c":3}');
  return db;
}

test('migration 16 adds the premise, the plan tables and the plan scope, keeping every existing row', () => {
  const db = buildV15Db();
  const tables = oldTables(db);
  const before = oldCounts(db, tables);
  const generations = db.query('SELECT id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at FROM generations ORDER BY id').all();

  migrate(db, MIGRATIONS.slice(0, 16));

  expect(version(db)).toBe(16);
  expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  expect(oldCounts(db, tables)).toEqual(before);
  expect(db.query('SELECT id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at FROM generations ORDER BY id').all()).toEqual(generations);
  expect(db.query('SELECT premise, plan_lean FROM stories WHERE id = 1').get()).toEqual({ premise: '', plan_lean: '' });
  expect(db.query('SELECT plan_chapter_id FROM threads WHERE id = 1').get()).toEqual({ plan_chapter_id: null });
  const names = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);
  expect(names).toContain('plan_chapters');
  expect(names).toContain('plan_runs');
  expect(names).toContain('plan_directions');
  expect(db.query('SELECT COUNT(*) AS n FROM plan_chapters').get()).toEqual({ n: 0 });
  expect(db.query('SELECT COUNT(*) AS n FROM plan_runs').get()).toEqual({ n: 0 });
  expect(db.query('SELECT COUNT(*) AS n FROM plan_directions').get()).toEqual({ n: 0 });

  db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json) VALUES ('plan', 1, 1, 'pending', '{}')").run();
  expect(() => db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json) VALUES ('nope', 1, 1, 'pending', '{}')").run()).toThrow();
  db.close();
});

test('plan rows follow their story and their written chapter', () => {
  const db = buildV15Db();
  migrate(db, MIGRATIONS.slice(0, 16));

  const chapter = Number(db.query("INSERT INTO chapters (story_id, position, title, body, origin) VALUES (1, 1, 'One', 'Text', 'generated')").run().lastInsertRowid);
  const card = Number(db.query("INSERT INTO plan_chapters (story_id, position, title, beats, chapter_id) VALUES (1, 1, 'The device', '- it hums', ?)").run(chapter).lastInsertRowid);
  const run = Number(db.query("INSERT INTO plan_runs (story_id, kind, count) VALUES (1, 'next', 3)").run().lastInsertRowid);
  db.query("INSERT INTO plan_directions (story_id, run_id, kind, lean, count, seq, title, pitch, chapters_json) VALUES (1, ?, 'next', '', 3, 0, 'A', 'P', '[]')").run(run);
  db.query('UPDATE threads SET plan_chapter_id = ? WHERE id = 1').run(card);

  db.query('DELETE FROM chapters WHERE id = ?').run(chapter);
  expect(db.query('SELECT chapter_id FROM plan_chapters WHERE id = ?').get(card)).toEqual({ chapter_id: null });
  expect(db.query('SELECT plan_chapter_id FROM threads WHERE id = 1').get()).toEqual({ plan_chapter_id: card });

  db.query('DELETE FROM stories WHERE id = 1').run();
  expect(db.query('SELECT COUNT(*) AS n FROM plan_chapters').get()).toEqual({ n: 0 });
  expect(db.query('SELECT COUNT(*) AS n FROM plan_runs').get()).toEqual({ n: 0 });
  expect(db.query('SELECT COUNT(*) AS n FROM plan_directions').get()).toEqual({ n: 0 });
  expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  db.close();
});
