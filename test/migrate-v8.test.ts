import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';

const version = (db: Database) => (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;

/** Every pre-existing user table and its row count. */
function counts(db: Database): Record<string, number> {
  const tables = db
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as { name: string }[];
  return Object.fromEntries(tables.map(({ name }) => [name, (db.query(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number }).n]));
}

/** An in-memory v8 database with two stories on two characters, a third sharing the first, an unused character and editor settings. */
function buildV8Db(): Database {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 8));
  db.exec('PRAGMA user_version = 8');
  db.exec(`
    INSERT INTO connections (id, name, base_url) VALUES (1, 'Mock', 'http://127.0.0.1:1/v1');
    INSERT INTO characters (id, name, description, system_prompt, connection_id, model, temperature, max_tokens, reasoning_effort, context_length) VALUES
      (1, 'Anna', 'Anna''s description', 'Anna''s prompt', 1, 'model-a', 0.7, 1000, 'high', 5000),
      (2, 'Ben', 'Ben''s description', 'Ben''s prompt', 1, 'model-b', 0.9, 2000, 'low', 8000),
      (3, 'Unused', 'Unused description', '', NULL, NULL, 0.8, 24000, 'medium', NULL);
    INSERT INTO stories (id, title, generate_template, character_id, owner_id, updated_at) VALUES
      (1, 'One', 'T', 1, 1, '2026-01-01 00:00:00'),
      (2, 'Two', 'T', 2, 1, '2026-03-01 00:00:00'),
      (3, 'Three', 'T', 1, 2, '2026-02-01 00:00:00');
    INSERT INTO threads (id, story_id) VALUES (1, 1), (2, 2), (3, 3);
    INSERT INTO chapters (id, story_id, position, title, body, origin) VALUES (1, 1, 1, 'Ch', 'Body', 'imported');
    INSERT INTO chapter_revisions (id, chapter_id, title, body, kind) VALUES (1, 1, 'Ch', 'Body', 'create');
    INSERT INTO drafts (id, thread_id, version, guide_snapshot) VALUES (1, 1, 1, 'guide');
    INSERT INTO draft_steps (id, draft_id, seq, origin_seq, kind, text) VALUES (1, 1, 1, 1, 'generated', 'text');
    INSERT INTO model_settings (id, role, story_id, connection_id, model, temperature, max_tokens, reasoning_effort, context_length, prompt) VALUES
      (1, 'editor', NULL, 1, 'editor-model', 0.2, 8000, 'medium', NULL, 'editor global prompt'),
      (2, 'editor', 1, 1, 'editor-story-model', 0.3, 4000, 'low', NULL, 'editor story prompt');
  `);
  return db;
}

test('migration 9 copies characters into the library and casts, and character settings into writer rows', () => {
  const db = buildV8Db();
  const before = counts(db);
  migrate(db, MIGRATIONS.slice(0, 9));
  expect(version(db)).toBe(9);

  // the same rows remain in every pre-existing table except model_settings, which gains writer rows
  const after = counts(db);
  for (const [table, n] of Object.entries(before)) if (table !== 'model_settings') expect([table, after[table]]).toEqual([table, n]);

  // description became personality byte for byte; the new library fields start empty; owner from the lowest story id
  expect(db.query('SELECT id, name, personality, voice, tags, owner_id, picture_version FROM characters ORDER BY id').all()).toEqual([
    { id: 1, name: 'Anna', personality: "Anna's description", voice: '', tags: '[]', owner_id: 1, picture_version: 0 },
    { id: 2, name: 'Ben', personality: "Ben's description", voice: '', tags: '[]', owner_id: 1, picture_version: 0 },
    { id: 3, name: 'Unused', personality: 'Unused description', voice: '', tags: '[]', owner_id: 1, picture_version: 0 },
  ]);

  // every story's character is its only cast member, position 1, empty layer
  expect(db.query('SELECT story_id, character_id, position, layer FROM story_characters ORDER BY story_id').all()).toEqual([
    { story_id: 1, character_id: 1, position: 1, layer: '' },
    { story_id: 2, character_id: 2, position: 1, layer: '' },
    { story_id: 3, character_id: 1, position: 1, layer: '' },
  ]);
  // the point of view starts as the narrator
  expect(db.query('SELECT id, pov_character_id FROM stories ORDER BY id').all()).toEqual([
    { id: 1, pov_character_id: null },
    { id: 2, pov_character_id: null },
    { id: 3, pov_character_id: null },
  ]);

  // each story gets a writer override with its character's settings and system prompt
  const writers = db.query("SELECT story_id, connection_id, model, temperature, max_tokens, reasoning_effort, context_length, prompt FROM model_settings WHERE role = 'writer' AND story_id IS NOT NULL ORDER BY story_id").all();
  expect(writers).toEqual([
    { story_id: 1, connection_id: 1, model: 'model-a', temperature: 0.7, max_tokens: 1000, reasoning_effort: 'high', context_length: 5000, prompt: "Anna's prompt" },
    { story_id: 2, connection_id: 1, model: 'model-b', temperature: 0.9, max_tokens: 2000, reasoning_effort: 'low', context_length: 8000, prompt: "Ben's prompt" },
    { story_id: 3, connection_id: 1, model: 'model-a', temperature: 0.7, max_tokens: 1000, reasoning_effort: 'high', context_length: 5000, prompt: "Anna's prompt" },
  ]);
  // the global writer copies the newest story's writer row (story 2)
  expect(db.query("SELECT story_id, connection_id, model, temperature, max_tokens, reasoning_effort, context_length, prompt FROM model_settings WHERE role = 'writer' AND story_id IS NULL").get()).toEqual({
    story_id: null,
    connection_id: 1,
    model: 'model-b',
    temperature: 0.9,
    max_tokens: 2000,
    reasoning_effort: 'low',
    context_length: 8000,
    prompt: "Ben's prompt",
  });

  // editor rows are untouched (including their ids)
  expect(db.query("SELECT id, story_id, model, prompt FROM model_settings WHERE role = 'editor' ORDER BY id").all()).toEqual([
    { id: 1, story_id: null, model: 'editor-model', prompt: 'editor global prompt' },
    { id: 2, story_id: 1, model: 'editor-story-model', prompt: 'editor story prompt' },
  ]);

  // migration 9 is additive: the old columns and values are still there (migration 10 retires them)
  expect(db.query('SELECT system_prompt, connection_id, model FROM characters WHERE id = 1').get()).toEqual({ system_prompt: "Anna's prompt", connection_id: 1, model: 'model-a' });
  expect((db.query('SELECT character_id FROM stories WHERE id = 1').get() as { character_id: number }).character_id).toBe(1);

  db.close();
});

test('a fresh database gains no writer row yet', () => {
  const db = new Database(':memory:');
  migrate(db);
  expect(version(db)).toBe(26);
  expect((db.query("SELECT COUNT(*) AS n FROM model_settings WHERE role = 'writer'").get() as { n: number }).n).toBe(0);
  db.close();
});
