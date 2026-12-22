import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';

const COLS = 'id, kind, thread_id, story_id, owner_id, target_id, status, request_json, error, created_at, finished_at';

/** A database at migration 20 with a story, a character, a chapter and two generation rows. */
function v20(): Database {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 20));
  db.query("INSERT INTO stories (id, title, generate_template, owner_id) VALUES (1, 'Fog', 'Write {n}.', 1)").run();
  db.query("INSERT INTO characters (id, name, owner_id) VALUES (1, 'Mara', 1)").run();
  db.query("INSERT INTO chapters (id, story_id, position, title, body, origin) VALUES (1, 1, 1, 'One', 'Text.', 'generated')").run();
  db.query("INSERT INTO generations (id, kind, story_id, target_id, status, request_json) VALUES (7, 'notes', 1, 3, 'done', '{}')").run();
  db.query("INSERT INTO generations (id, kind, owner_id, target_id, status, request_json, error) VALUES (9, 'picture', 1, 4, 'error', '{}', 'no')").run();
  return db;
}

test('migration 21 keeps every generation row, takes the cast kind and never reuses a run id', () => {
  const db = v20();
  const before = db.query(`SELECT ${COLS} FROM generations ORDER BY id`).all();

  migrate(db);

  expect((db.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(26);
  expect(db.query(`SELECT ${COLS} FROM generations ORDER BY id`).all()).toEqual(before);
  db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json) VALUES ('cast', 1, 1, 'done', '{}')").run();
  expect(() => db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json) VALUES ('bogus', 1, 1, 'done', '{}')").run()).toThrow();
  db.query('DELETE FROM generations WHERE id = 10').run();
  const next = Number(db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json) VALUES ('cast', 1, 1, 'pending', '{}')").run().lastInsertRowid);
  expect(next).toBe(11);
  db.close();
});

test('migration 21 makes the cast tables with their checks, defaults and cascades', () => {
  const db = v20();
  migrate(db);

  const snap = Number(
    db.query("INSERT INTO cast_snapshots (story_id, character_id, personality, looks, voice, layer, reason) VALUES (1, 1, 'p', 'l', 'v', 'y', 'suggestions')").run().lastInsertRowid,
  );
  expect(() => db.query("INSERT INTO cast_snapshots (story_id, character_id, personality, looks, voice, layer, reason) VALUES (1, 1, 'p', 'l', 'v', 'y', 'nope')").run()).toThrow();
  expect(db.query('SELECT texts_after, drifted FROM cast_snapshots WHERE id = ?').get(snap)).toEqual({ texts_after: null, drifted: 0 });
  const run = Number(db.query("INSERT INTO cast_runs (story_id, kind, chapter_id, read_to) VALUES (1, 'chapter', 1, 1)").run().lastInsertRowid);
  expect(() => db.query("INSERT INTO cast_runs (story_id, kind, read_to) VALUES (1, 'other', 1)").run()).toThrow();
  expect(() => db.query("INSERT INTO cast_runs (story_id, kind) VALUES (1, 'distill')").run()).toThrow();
  expect(db.query('SELECT reply, reasoning, outcome FROM cast_runs WHERE id = ?').get(run)).toEqual({ reply: '', reasoning: '', outcome: null });
  const ins = db.query("INSERT INTO cast_suggestions (run_id, seq, character_id, field, op, snapshot_id) VALUES (?, 1, 1, ?, 'add', ?)");
  ins.run(run, 'looks', snap);
  expect(() => ins.run(run, 'name', null)).toThrow();
  expect(db.query('SELECT state, old_text, new_text, reason, chapter FROM cast_suggestions').get()).toEqual({ state: 'pending', old_text: '', new_text: '', reason: '', chapter: null });

  db.query('DELETE FROM cast_snapshots').run();
  expect(db.query('SELECT snapshot_id FROM cast_suggestions').get()).toEqual({ snapshot_id: null });
  db.query('DELETE FROM chapters WHERE id = 1').run();
  expect(db.query('SELECT chapter_id, read_to FROM cast_runs').get()).toEqual({ chapter_id: null, read_to: 1 });
  db.query('DELETE FROM characters WHERE id = 1').run();
  expect(db.query('SELECT COUNT(*) AS n FROM cast_suggestions').get()).toEqual({ n: 0 });
  db.query('DELETE FROM stories WHERE id = 1').run();
  expect(db.query('SELECT (SELECT COUNT(*) FROM cast_runs) + (SELECT COUNT(*) FROM cast_snapshots) AS n').get()).toEqual({ n: 0 });
  db.close();
});

test('migration 23 adds cast_people with its state check, defaults and cascades', () => {
  const db = v20();
  migrate(db);
  const run = Number(db.query("INSERT INTO cast_runs (story_id, kind, read_to) VALUES (1, 'distill', 1)").run().lastInsertRowid);
  const id = Number(db.query("INSERT INTO cast_people (run_id, seq, name) VALUES (?, 1, 'Tom Reed')").run(run).lastInsertRowid);
  expect(db.query('SELECT personality, looks, voice, story, reason, chapter, state, character_id FROM cast_people WHERE id = ?').get(id)).toEqual({
    personality: '',
    looks: '',
    voice: '',
    story: '',
    reason: '',
    chapter: null,
    state: 'pending',
    character_id: null,
  });
  expect(() => db.query("UPDATE cast_people SET state = 'applied' WHERE id = ?").run(id)).toThrow();
  db.query("UPDATE cast_people SET state = 'added', character_id = 1 WHERE id = ?").run(id);
  db.query('DELETE FROM characters WHERE id = 1').run();
  expect(db.query('SELECT state, character_id FROM cast_people WHERE id = ?').get(id)).toEqual({ state: 'added', character_id: null });
  db.query('DELETE FROM stories WHERE id = 1').run();
  expect(db.query('SELECT COUNT(*) AS n FROM cast_people').get()).toEqual({ n: 0 });
  db.close();
});
