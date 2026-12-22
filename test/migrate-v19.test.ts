import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';

test('migration 19 keeps every generation row, takes the story picture kinds and never reuses a run id', () => {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 18));
  db.query("INSERT INTO stories (id, title, generate_template, owner_id) VALUES (1, 'Fog', 'Write {n}.', 1)").run();
  db.query("INSERT INTO picture_settings (id, style) VALUES (1, 'Ink')").run();
  db.query("INSERT INTO generations (id, kind, story_id, target_id, status, request_json) VALUES (7, 'notes', 1, 3, 'done', '{}')").run();
  db.query("INSERT INTO generations (id, kind, owner_id, target_id, status, request_json, error) VALUES (9, 'picture', 1, 4, 'error', '{}', 'no')").run();
  const cols = 'id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at';
  const before = db.query(`SELECT ${cols} FROM generations ORDER BY id`).all();

  migrate(db);

  expect((db.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(26);
  expect(db.query(`SELECT ${cols} FROM generations ORDER BY id`).all()).toEqual(before);
  expect(db.query('SELECT scene_style FROM picture_settings').get()).toEqual({ scene_style: '' });
  const draft = Number(db.query("INSERT INTO story_picture_drafts (story_id, angle) VALUES (1, 'a threshold')").run().lastInsertRowid);
  db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json) VALUES ('scene', 1, ?, 'done', '{}')").run(draft);
  db.query('DELETE FROM generations WHERE id = 9').run();
  db.query('DELETE FROM generations WHERE id = 10').run();
  const next = Number(db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json) VALUES ('story_picture', 1, ?, 'pending', '{}')").run(draft).lastInsertRowid);
  expect(next).toBe(11);
  db.query('DELETE FROM stories WHERE id = 1').run();
  expect(db.query('SELECT COUNT(*) AS n FROM story_picture_drafts').get()).toEqual({ n: 0 });
  expect(db.query("SELECT COUNT(*) AS n FROM generations WHERE kind IN ('scene','story_picture')").get()).toEqual({ n: 0 });
  db.close();
});
