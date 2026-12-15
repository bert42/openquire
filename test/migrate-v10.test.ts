import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';

const version = (db: Database) => (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
const columns = (db: Database, table: string) => (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

/** A v10 database with two stories: one with a point-of-view member and chapters, one following the narrator. */
function buildV10Db(): { db: Database; mara: number } {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 10));
  db.exec(`
    INSERT INTO characters (id, name, personality) VALUES (1, 'Mara', 'Keeper of the light.'), (2, 'Ben', 'A friend.');
    INSERT INTO stories (id, title, generate_template, notes, pov_character_id) VALUES
      (1, 'With a member', 'Write {n}.', 'Notes.', 1),
      (2, 'Narrator', 'Write {n}.', '', NULL);
    INSERT INTO story_characters (story_id, character_id, position, layer) VALUES (1, 1, 1, ''), (1, 2, 2, ''), (2, 1, 1, '');
    INSERT INTO chapters (id, story_id, position, title, body, origin) VALUES
      (1, 1, 1, 'One', 'Body one.', 'imported'),
      (2, 1, 2, 'Two', 'Body two.', 'generated'),
      (3, 2, 1, 'Only', 'Body.', 'imported');
    INSERT INTO threads (id, story_id, kind, chapter_id, guide) VALUES
      (1, 1, 'next', NULL, ''),
      (2, 1, 'rework', 2, 'Rework.'),
      (3, 2, 'next', NULL, '');
    INSERT INTO drafts (id, thread_id, version, generated_text, guide_snapshot) VALUES (1, 2, 1, 'Body two.', 'Rework.');
    UPDATE threads SET selected_draft_id = 1 WHERE id = 2;
  `);
  return { db, mara: 1 };
}

test('migration 11 gives chapters the story point of view and reworks their chapter value', () => {
  const { db } = buildV10Db();
  expect(version(db)).toBe(10);
  expect(columns(db, 'threads')).not.toContain('pov_mode');

  migrate(db);

  expect(version(db)).toBe(17);
  expect(columns(db, 'threads')).toEqual(expect.arrayContaining(['pov_mode', 'pov_character_id']));
  expect(columns(db, 'chapters')).toContain('pov_character_id');
  // both chapters of the member story hold her; the narrator story holds null
  expect(db.query('SELECT id, pov_character_id FROM chapters ORDER BY id').all()).toEqual([
    { id: 1, pov_character_id: 1 },
    { id: 2, pov_character_id: 1 },
    { id: 3, pov_character_id: null },
  ]);
  // the rework follows its chapter's stored member; the next thread still follows the story
  expect(db.query('SELECT id, pov_mode, pov_character_id FROM threads ORDER BY id').all()).toEqual([
    { id: 1, pov_mode: 'story', pov_character_id: null },
    { id: 2, pov_mode: 'character', pov_character_id: 1 },
    { id: 3, pov_mode: 'story', pov_character_id: null },
  ]);
  // a narrator chapter's chapter value is null and a rework of it is the narrator
  db.query("UPDATE chapters SET pov_character_id = NULL WHERE id = 2").run();
  expect(db.query('SELECT pov_character_id FROM chapters WHERE id = 2').get()).toEqual({ pov_character_id: null });
  db.close();
});

test('a v10 narrator story migrates to null chapters and a narrator rework, and the next thread follows the story', () => {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 10));
  db.exec(`
    INSERT INTO characters (id, name) VALUES (1, 'Mara');
    INSERT INTO stories (id, title, generate_template, pov_character_id) VALUES (1, 'Narrator', 'Write {n}.', NULL);
    INSERT INTO story_characters (story_id, character_id, position) VALUES (1, 1, 1);
    INSERT INTO chapters (id, story_id, position, title, body, origin) VALUES (1, 1, 1, 'One', 'Body.', 'imported');
    INSERT INTO threads (id, story_id, kind, chapter_id) VALUES (1, 1, 'next', NULL), (2, 1, 'rework', 1);
  `);
  migrate(db);
  expect(version(db)).toBe(17);
  expect(db.query('SELECT pov_character_id FROM chapters WHERE id = 1').get()).toEqual({ pov_character_id: null });
  expect(db.query('SELECT id, pov_mode, pov_character_id FROM threads ORDER BY id').all()).toEqual([
    { id: 1, pov_mode: 'story', pov_character_id: null },
    { id: 2, pov_mode: 'narrator', pov_character_id: null },
  ]);
  db.close();
});
