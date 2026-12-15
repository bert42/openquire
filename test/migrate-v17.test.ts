import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';

test('migration 17 gives a direction an empty used list and leaves the row as it was', () => {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 16));
  db.query("INSERT INTO stories (id, title, generate_template, owner_id) VALUES (1, 'Fog', 'Write {n}.', 1)").run();
  const run = Number(db.query("INSERT INTO plan_runs (story_id, kind, count) VALUES (1, 'next', 2)").run().lastInsertRowid);
  db.query("INSERT INTO plan_directions (story_id, run_id, kind, lean, count, seq, title, pitch, chapters_json) VALUES (1, ?, 'next', 'darker', 2, 0, 'A', 'P', '[{\"title\":\"T\",\"beats\":[\"x\"]}]')").run(run);
  const cols = 'id, story_id, run_id, kind, lean, count, seq, title, pitch, chapters_json';
  const before = db.query(`SELECT ${cols} FROM plan_directions`).all();

  migrate(db);

  expect((db.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(17);
  expect(db.query(`SELECT ${cols} FROM plan_directions`).all()).toEqual(before);
  expect(db.query('SELECT used_json FROM plan_directions').get()).toEqual({ used_json: '[]' });
  db.close();
});
