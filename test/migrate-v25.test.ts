import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';

/** A database at migration 24 with a story, two chapters and one generation row. */
function v24(): Database {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 24));
  db.query("INSERT INTO stories (id, title, generate_template, owner_id) VALUES (1, 'Tide', 'g', 1)").run();
  db.query("INSERT INTO chapters (id, story_id, position, title, body, origin) VALUES (1, 1, 1, 'One', 'First.', 'generated'), (2, 1, 2, 'Two', 'Second.', 'imported')").run();
  db.query("INSERT INTO generations (id, kind, story_id, target_id, status, request_json, error, created_at, finished_at) VALUES (7, 'notes', 1, 3, 'error', '{\"a\":1}', 'boom', '2026-01-01 00:00:00', '2026-01-01 00:00:05')").run();
  return db;
}

test('migration 25 adds the summary columns with their defaults and keeps the generation rows', () => {
  const db = v24();
  migrate(db);
  expect((db.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(26);
  expect(db.query('SELECT summary, summary_of FROM chapters ORDER BY id').all()).toEqual([
    { summary: '', summary_of: '' },
    { summary: '', summary_of: '' },
  ]);
  expect(db.query('SELECT summarize_older, full_chapters FROM stories WHERE id = 1').get()).toEqual({ summarize_older: 0, full_chapters: 5 });
  expect(db.query('SELECT id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at FROM generations').all()).toEqual([
    { id: 7, kind: 'notes', thread_id: null, story_id: 1, owner_id: null, target_id: 3, status: 'error', request_json: '{"a":1}', error: 'boom', created_at: '2026-01-01 00:00:00', finished_at: '2026-01-01 00:00:05' },
  ]);
  expect(() => db.query('UPDATE stories SET summarize_older = 2 WHERE id = 1').run()).toThrow();
  db.close();
});

test('migration 25 lets a summary generation and its run be stored; the run goes with its chapter and ids are not reused', () => {
  const db = v24();
  migrate(db);
  const run = Number(db.query("INSERT INTO summary_runs (chapter_id, body_of) VALUES (1, 'abc')").run().lastInsertRowid);
  expect(db.query('SELECT chain, reply, reasoning, model, usage_json FROM summary_runs WHERE id = ?').get(run)).toEqual({ chain: 0, reply: '', reasoning: '', model: null, usage_json: null });
  expect(() => db.query("INSERT INTO summary_runs (chapter_id, body_of, chain) VALUES (1, 'abc', 2)").run()).toThrow();
  const gen = Number(db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json) VALUES ('summary', 1, ?, 'pending', '{}')").run(run).lastInsertRowid);
  expect(gen).toBe(8);
  db.query('DELETE FROM generations WHERE id = ?').run(gen);
  expect(Number(db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json) VALUES ('summary', 1, ?, 'pending', '{}')").run(run).lastInsertRowid)).toBe(9);
  expect(() => db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json) VALUES ('nope', 1, 1, 'pending', '{}')").run()).toThrow();
  db.query('DELETE FROM chapters WHERE id = 1').run();
  expect(db.query('SELECT COUNT(*) AS n FROM summary_runs').get()).toEqual({ n: 0 });
  db.close();
});
