import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';

const KINDS = ['brainstorm', 'draft', 'check', 'rewrite', 'notes', 'sheet', 'picture', 'plan', 'scene', 'story_picture', 'cast', 'summary'] as const;

/** A database at migration 26 with a story, two chapters and one generation of each existing kind. */
function v26(): Database {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 26));
  db.query("INSERT INTO stories (id, title, generate_template, owner_id) VALUES (1, 'Tide', 'g', 1)").run();
  db.query("INSERT INTO chapters (id, story_id, position, title, body, origin) VALUES (1, 1, 1, 'One', 'First.', 'generated'), (2, 1, 2, 'Two', 'Second.', 'imported')").run();
  db.query('INSERT INTO threads (id, story_id) VALUES (1, 1)').run();
  const insert = db.query('INSERT INTO generations (id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  KINDS.forEach((kind, i) => {
    const thread = ['brainstorm', 'draft', 'check', 'rewrite'].includes(kind) ? 1 : null;
    const story = ['brainstorm', 'draft', 'check', 'rewrite'].includes(kind) ? null : ['sheet', 'picture'].includes(kind) ? null : 1;
    const owner = ['sheet', 'picture'].includes(kind) ? 1 : null;
    insert.run(i + 1, kind, thread, story, owner, i + 100, 'done', '{"a":1}', kind === 'notes' ? 'boom' : null, '2026-01-01 00:00:00', '2026-01-01 00:00:05');
  });
  return db;
}

test('migration 27 adds the map columns with their defaults and keeps every generation row and its id', () => {
  const db = v26();
  const before = db.query('SELECT id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at FROM generations ORDER BY id').all();
  migrate(db);
  expect((db.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(28);
  expect(db.query('SELECT map_facts, map_of FROM chapters ORDER BY id').all()).toEqual([
    { map_facts: '', map_of: '' },
    { map_facts: '', map_of: '' },
  ]);
  expect(db.query('SELECT map_themes, map_themes_of FROM stories WHERE id = 1').get()).toEqual({ map_themes: '', map_themes_of: '' });
  expect(db.query('SELECT id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at FROM generations ORDER BY id').all()).toEqual(before);
  db.close();
});

test('migration 27 lets a map generation and its chapter or themes run be stored; the run goes with its chapter', () => {
  const db = v26();
  migrate(db);
  const chapterRun = Number(db.query("INSERT INTO map_runs (story_id, chapter_id, body_of) VALUES (1, 1, 'abc')").run().lastInsertRowid);
  expect(db.query('SELECT stored, reply, reasoning, model, usage_json FROM map_runs WHERE id = ?').get(chapterRun)).toEqual({
    stored: 0,
    reply: '',
    reasoning: '',
    model: null,
    usage_json: null,
  });
  const themesRun = Number(db.query("INSERT INTO map_runs (story_id, chapter_id, body_of) VALUES (1, NULL, 'def')").run().lastInsertRowid);
  expect(() => db.query("INSERT INTO map_runs (story_id, body_of, stored) VALUES (1, 'x', 2)").run()).toThrow();
  const gen = Number(db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json) VALUES ('map', 1, ?, 'pending', '{}')").run(chapterRun).lastInsertRowid);
  expect(gen).toBe(13);
  db.query('DELETE FROM generations WHERE id = ?').run(gen);
  expect(Number(db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json) VALUES ('map', 1, ?, 'pending', '{}')").run(themesRun).lastInsertRowid)).toBe(14);
  expect(() => db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json) VALUES ('nope', 1, 1, 'pending', '{}')").run()).toThrow();
  db.query('DELETE FROM chapters WHERE id = 1').run();
  expect(db.query('SELECT id FROM map_runs ORDER BY id').all()).toEqual([{ id: themesRun }]);
  db.query('DELETE FROM stories WHERE id = 1').run();
  expect(db.query('SELECT COUNT(*) AS n FROM map_runs').get()).toEqual({ n: 0 });
  db.close();
});
