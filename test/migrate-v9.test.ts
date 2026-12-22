import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BRAINSTORM_TEMPLATE_V10, BRAINSTORM_TEMPLATE_V15, BRAINSTORM_TEMPLATE_V2, MIGRATIONS, migrate, openDb, type Migration } from '../src/lib/server/db';

const version = (db: Database) => (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
const foreignKeys = (db: Database) => (db.query('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys;
const columns = (db: Database, table: string) => (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

/** Every user table and its row count. */
function counts(db: Database): Record<string, number> {
  const tables = db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[];
  return Object.fromEntries(tables.map(({ name }) => [name, (db.query(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number }).n]));
}

/** Every index, trigger and view, with its SQL. */
const schemaObjects = (db: Database) => db.query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('index', 'trigger', 'view') ORDER BY name").all();

/** The CREATE statements of every table but the ones rebuilt by a later migration and the two migration 11 alters. */
const otherTables = (db: Database) =>
  db
    .query(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT IN ('stories', 'characters', 'threads', 'chapters', 'generations', 'character_drafts', 'picture_settings', 'picture_drafts', 'plan_chapters', 'plan_runs', 'plan_directions', 'story_pictures', 'story_picture_drafts', 'cast_runs', 'cast_suggestions', 'cast_snapshots', 'cast_people', 'character_gallery', 'summary_runs', 'map_runs') ORDER BY name",
    )
    .all();

/** A column's shape without its position. */
const shapeOf = (db: Database, table: string) =>
  (db.query(`PRAGMA table_xinfo(${table})`).all() as { cid: number; name: string; type: string; notnull: number; dflt_value: string | null; pk: number; hidden: number }[]).map(({ cid: _cid, ...rest }) => rest);

/**
 * An in-memory database at version 9 as it looks after use: a character from before the library (old settings filled),
 * characters made in the library (old columns at their defaults), two owners' hidden placeholders as the legacy
 * character of stories with no cast, pictures, cast rows with layers, points of view and a row in every other table.
 */
function buildV9Db(): Database {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 9));
  db.exec(`
    INSERT INTO connections (id, name, base_url) VALUES (1, 'Mock', 'http://127.0.0.1:1/v1');
    INSERT INTO characters (id, name, personality, system_prompt, connection_id, model, temperature, max_tokens, reasoning_effort, context_length, voice, tags, owner_id, picture_version) VALUES
      (1, 'Anna Vell', 'From before the library.', 'An old prompt.', 1, 'model-a', 0.7, 1000, 'high', 5000, 'Dry.', '["pilot"]', 1, 2);
    INSERT INTO characters (id, name, personality, voice, tags, owner_id, picture_version) VALUES
      (2, 'Ben Okafor', 'Quiet.', '', '[]', 1, 1),
      (3, '', '', '', '[]', 1, 0),
      (4, 'Cleo Marsh', '', 'Fast talker.', '["thief","rogue"]', 1, 0),
      (5, 'Else Brandt', 'Patient.', '', '[]', 2, 0),
      (6, '', '', '', '[]', 2, 0),
      (7, 'Dov Ilan', 'Not in a story yet.', '', '[]', 1, 0);
    INSERT INTO character_pictures (character_id, mime, bytes) VALUES (1, 'image/png', x'89504E470D0A1A0A'), (2, 'image/webp', x'524946460000000057454250');
    INSERT INTO stories (id, title, generate_template, brainstorm_template, character_id, owner_id, notes, pov_character_id, updated_at) VALUES
      (1, 'The Ledger', 'Write {n}.', 'Brainstorm.', 1, 1, 'Notes.', 2, '2026-12-01 10:00:00'),
      (3, 'Far Shore', 'Write {n}.', 'Brainstorm.', 5, 2, '', 5, '2026-12-03 10:00:00');
    INSERT INTO stories (id, title, generate_template, character_id, owner_id, user_name) VALUES
      (2, 'Empty Road', 'Write {n}.', 3, 1, 'Rae'),
      (4, 'Blank Page', 'Write {n}.', 6, 2, 'the author');
    INSERT INTO story_characters (story_id, character_id, position, layer) VALUES
      (1, 1, 1, 'Here she lies about the ledger.'), (1, 2, 2, ''), (1, 4, 3, 'Owes Anna money.'), (3, 5, 1, '');
    INSERT INTO chapters (id, story_id, position, title, body, origin) VALUES
      (1, 1, 1, 'One', 'Body one.', 'imported'), (2, 1, 2, 'Two', 'Body two.', 'generated'), (3, 3, 1, 'Shore', 'Body.', 'imported');
    INSERT INTO chapter_revisions (id, chapter_id, title, body, kind) VALUES
      (1, 1, 'One', 'Body one.', 'create'), (2, 2, 'Two', 'Body two.', 'create'), (3, 2, 'Two', 'Body two, edited.', 'edit');
    INSERT INTO threads (id, story_id, guide, chapter_id, kind, archived_at) VALUES
      (1, 1, 'A guide.', NULL, 'next', NULL), (2, 2, '', NULL, 'next', NULL), (3, 3, '', NULL, 'next', NULL), (4, 4, '', NULL, 'next', NULL),
      (5, 1, 'Rework it.', 2, 'rework', NULL), (6, 1, 'Old.', NULL, 'next', '2026-11-01 10:00:00');
    INSERT INTO messages (id, thread_id, role, content) VALUES (1, 1, 'user', 'What next?'), (2, 1, 'assistant', 'A storm.');
    INSERT INTO drafts (id, thread_id, version, generated_text, guide_snapshot) VALUES (1, 1, 1, 'Draft one.', 'A guide.'), (2, 5, 1, 'Reworked.', 'Rework it.');
    UPDATE threads SET selected_draft_id = 1 WHERE id = 1;
    INSERT INTO draft_steps (id, draft_id, seq, origin_seq, kind, text) VALUES (1, 1, 1, 1, 'generated', 'Draft one.'), (2, 1, 2, 2, 'edit', 'Draft one, edited.');
    INSERT INTO checks (id, draft_id, step_id, reply, outcome) VALUES (1, 1, 2, '{}', 'ok');
    INSERT INTO findings (id, draft_id, check_id, seq, paragraph, quote, category, title, explanation) VALUES (1, 1, 1, 1, 1, 'Draft', 'continuity', 'A slip', 'Explained.');
    INSERT INTO rewrites (id, draft_id, step_id, from_par, to_par, original, instruction, finding_id) VALUES (1, 1, 2, 1, 1, 'Draft', 'Tighten.', 1);
    INSERT INTO notes_snapshots (id, story_id, notes, reason) VALUES (1, 1, 'Notes before.', 'suggestions');
    INSERT INTO notes_runs (id, story_id, kind, chapter_id, snapshot_id, outcome) VALUES (1, 1, 'chapter', 1, 1, 'ok');
    INSERT INTO notes_suggestions (id, run_id, seq, op, new_line) VALUES (1, 1, 1, 'add', 'A line.');
    INSERT INTO generations (id, kind, thread_id, story_id, target_id, status, request_json) VALUES
      (1, 'draft', 1, NULL, 1, 'done', '{}'), (2, 'check', 1, NULL, 1, 'done', '{}'), (3, 'notes', NULL, 1, 1, 'done', '{}'), (4, 'brainstorm', 1, NULL, 2, 'done', '{}');
    INSERT INTO model_settings (role, story_id, connection_id, model, temperature, max_tokens, reasoning_effort, context_length, prompt) VALUES
      ('editor', NULL, 1, 'editor-model', 0.2, 8000, 'medium', NULL, 'Editor prompt.'),
      ('writer', NULL, 1, 'writer-model', 0.8, 24000, 'medium', NULL, 'Writer prompt.'),
      ('writer', 1, 1, 'model-a', 0.7, 1000, 'high', 5000, 'An old prompt.'),
      ('editor', 3, NULL, NULL, 0.2, 8000, 'medium', NULL, '');
  `);
  return db;
}

/** The library fields of every character, by id. */
const library = (db: Database) => db.query('SELECT id, owner_id, name, personality, voice, tags, picture_version FROM characters ORDER BY id').all();

test('migration 10 rebuilds characters and stories without the old columns and loses no row', () => {
  const db = buildV9Db();
  expect(version(db)).toBe(9);
  const before = counts(db);
  const objects = schemaObjects(db);
  const others = otherTables(db);
  const storyShape = shapeOf(db, 'stories').filter((c) => c.name !== 'character_id');
  const planShape = [
    { name: 'premise', type: 'TEXT', notnull: 1, dflt_value: "''", pk: 0, hidden: 0 },
    { name: 'plan_lean', type: 'TEXT', notnull: 1, dflt_value: "''", pk: 0, hidden: 0 },
    { name: 'summarize_older', type: 'INTEGER', notnull: 1, dflt_value: '0', pk: 0, hidden: 0 },
    { name: 'full_chapters', type: 'INTEGER', notnull: 1, dflt_value: '5', pk: 0, hidden: 0 },
    { name: 'banned_phrases', type: 'TEXT', notnull: 1, dflt_value: "''", pk: 0, hidden: 0 },
    { name: 'map_themes', type: 'TEXT', notnull: 1, dflt_value: "''", pk: 0, hidden: 0 },
    { name: 'map_themes_of', type: 'TEXT', notnull: 1, dflt_value: "''", pk: 0, hidden: 0 },
    { name: 'map_people', type: 'TEXT', notnull: 1, dflt_value: "''", pk: 0, hidden: 0 },
    { name: 'map_people_of', type: 'TEXT', notnull: 1, dflt_value: "''", pk: 0, hidden: 0 },
  ];
  const storyRows = (db.query('SELECT * FROM stories ORDER BY id').all() as Record<string, unknown>[]).map(({ character_id: _c, ...rest }) => rest);
  const libraryBefore = library(db);
  // the placeholders are in no cast and no point of view, so nothing refers to them but the legacy column
  expect(db.query("SELECT COUNT(*) AS n FROM story_characters sc JOIN characters c ON c.id = sc.character_id WHERE c.name = ''").get()).toEqual({ n: 0 });
  expect(db.query("SELECT COUNT(*) AS n FROM stories s JOIN characters c ON c.id = s.pov_character_id WHERE c.name = ''").get()).toEqual({ n: 0 });

  migrate(db);

  expect(version(db)).toBe(28);
  expect(foreignKeys(db)).toBe(1);
  expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  // every table keeps its rows; characters loses only the two placeholders, and later migrations add empty tables
  const after = counts(db);
  expect(after).toEqual({ ...before, characters: before.characters! - 2, character_drafts: 0, picture_settings: 0, picture_drafts: 0, plan_chapters: 0, plan_runs: 0, plan_directions: 0, story_pictures: 0, story_picture_drafts: 0, cast_runs: 0, cast_suggestions: 0, cast_snapshots: 0, cast_people: 0, character_gallery: before.character_pictures!, summary_runs: 0, map_runs: 0 });
  // no index, trigger or view is lost, and no other table's definition changed (the new picture tables' own indexes are
  // not part of the old schema)
  const newTables = new Set(['picture_settings', 'picture_drafts', 'plan_chapters', 'plan_runs', 'plan_directions', 'story_pictures', 'story_picture_drafts', 'cast_people', 'character_gallery', 'summary_runs', 'map_runs']);
  expect(schemaObjects(db).filter((o) => !newTables.has((o as { tbl_name: string }).tbl_name))).toEqual(objects);
  expect(otherTables(db)).toEqual(others);

  // characters: exactly the library columns; the old ones are gone
  expect(columns(db, 'characters')).toEqual(['id', 'owner_id', 'name', 'personality', 'voice', 'tags', 'picture_version', 'created_at', 'updated_at', 'looks']);
  expect(db.query('PRAGMA foreign_key_list(characters)').all()).toEqual([]);
  expect(library(db)).toEqual(libraryBefore.filter((c) => (c as { name: string }).name !== ''));
  for (const c of db.query('SELECT created_at, updated_at FROM characters').all() as { created_at: string; updated_at: string }[]) {
    expect(c.created_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(c.updated_at).toBe(c.created_at);
  }

  // stories: every other column as it was, defaults and constraints included; only the point of view refers to characters
  expect(columns(db, 'stories')).not.toContain('character_id');
  expect(shapeOf(db, 'stories')).toEqual([...storyShape, ...planShape]);
  // (migration 15 then gives the stories still on an earlier default instruction the current one; migration 16 adds the premise)
  const earlier = [BRAINSTORM_TEMPLATE_V2, BRAINSTORM_TEMPLATE_V10];
  expect(db.query('SELECT * FROM stories ORDER BY id').all()).toEqual(
    storyRows.map((s) => ({
      ...(earlier.includes(s.brainstorm_template as string) ? { ...s, brainstorm_template: BRAINSTORM_TEMPLATE_V15 } : s),
      premise: '',
      plan_lean: '',
      summarize_older: 0,
      full_chapters: 5,
      banned_phrases: '',
      map_themes: '',
      map_themes_of: '',
      map_people: '',
      map_people_of: '',
    })),
  );
  expect((db.query('PRAGMA foreign_key_list(stories)').all() as { table: string; from: string; to: string; on_delete: string }[]).map((f) => [f.table, f.from, f.to, f.on_delete])).toEqual([
    ['characters', 'pov_character_id', 'id', 'SET NULL'],
  ]);

  // the column defaults still apply to a new story
  db.query("INSERT INTO stories (title, generate_template) VALUES ('New', 'Write {n}.')").run();
  expect(db.query("SELECT user_name, owner_id, pov_character_id, brainstorm_template LIKE 'This is a planning conversation%' AS bt FROM stories WHERE title = 'New'").get()).toEqual({
    user_name: 'the author',
    owner_id: 1,
    pov_character_id: null,
    bt: 1,
  });

  // running it again does nothing
  migrate(db);
  expect(version(db)).toBe(28);
  db.close();
});

test('after migration 10, deleting a character removes her cast rows and picture, clears a point of view and keeps the chapters', () => {
  const db = buildV9Db();
  migrate(db);
  expect(foreignKeys(db)).toBe(1);
  db.query('DELETE FROM characters WHERE id = 2').run();
  expect(db.query('SELECT character_id FROM story_characters WHERE story_id = 1 ORDER BY position').all()).toEqual([{ character_id: 1 }, { character_id: 4 }]);
  expect(db.query('SELECT pov_character_id FROM stories WHERE id = 1').get()).toEqual({ pov_character_id: null });
  expect(db.query('SELECT character_id FROM character_pictures ORDER BY character_id').all()).toEqual([{ character_id: 1 }]);
  expect(db.query('SELECT COUNT(*) AS n FROM chapters WHERE story_id = 1').get()).toEqual({ n: 2 });
  // deleting a story still takes its own rows with it
  db.query('DELETE FROM stories WHERE id = 1').run();
  expect(db.query('SELECT COUNT(*) AS n FROM chapters WHERE story_id = 1').get()).toEqual({ n: 0 });
  expect(db.query('SELECT COUNT(*) AS n FROM story_characters WHERE story_id = 1').get()).toEqual({ n: 0 });
  expect(db.query('SELECT COUNT(*) AS n FROM characters WHERE id = 1').get()).toEqual({ n: 1 });
  db.close();
});

test('a migration that leaves a dangling reference is rolled back: version, columns and rows stay, foreign keys are on again', () => {
  const db = buildV9Db();
  const before = counts(db);
  const ten = MIGRATIONS[9] as Exclude<Migration, string>;
  const broken: Migration[] = [...MIGRATIONS.slice(0, 9), { sql: ten.sql + "\nINSERT INTO story_characters (story_id, character_id, position) VALUES (1, 999, 9);", foreignKeysOff: true }];
  expect(() => migrate(db, broken)).toThrow(/story_characters/);
  expect(version(db)).toBe(9);
  expect(foreignKeys(db)).toBe(1);
  expect(counts(db)).toEqual(before);
  expect(columns(db, 'stories')).toContain('character_id');
  expect(columns(db, 'characters')).toContain('system_prompt');
  expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  db.close();
});

test('a migration that turns foreign keys off refuses to run inside an open transaction', () => {
  const db = buildV9Db();
  db.exec('BEGIN');
  expect(() => migrate(db)).toThrow(/transaction/);
  db.exec('ROLLBACK');
  expect(version(db)).toBe(9);
  expect(foreignKeys(db)).toBe(1);
  db.close();
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'openquire-v9-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('opening a v9 file backs it up as .bak-v9 first, then migrates it to 10', () => {
  const path = join(dir, 'q.db');
  const v9 = buildV9Db();
  v9.exec(`VACUUM INTO '${path}'`);
  v9.close();
  const db = openDb(path);
  expect(version(db)).toBe(28);
  expect(foreignKeys(db)).toBe(1);
  db.close();
  expect(existsSync(path + '.bak-v9')).toBe(true);
  const bak = new Database(path + '.bak-v9', { readonly: true });
  expect(version(bak)).toBe(9);
  expect(columns(bak, 'stories')).toContain('character_id');
  expect(bak.query("SELECT COUNT(*) AS n FROM characters WHERE name = ''").get()).toEqual({ n: 2 });
  bak.close();
});

test('a fresh database is at version 10 with the library columns', () => {
  const db = new Database(':memory:');
  migrate(db);
  expect(version(db)).toBe(28);
  expect(columns(db, 'characters')).toEqual(['id', 'owner_id', 'name', 'personality', 'voice', 'tags', 'picture_version', 'created_at', 'updated_at', 'looks']);
  expect(columns(db, 'stories')).not.toContain('character_id');
  db.close();
});
