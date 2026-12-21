import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';
import { DEFAULT_EDITOR_PROMPT } from '../src/lib/server/review/prompts';

/** An in-memory database at the schema of migrations 1-5 (user_version 5). */
function v5(): Database {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 5));
  db.exec('PRAGMA user_version = 5');
  return db;
}

test('migration 6: findings gain a confidence, existing ones are sure', () => {
  const db = v5();
  db.exec("INSERT INTO characters (name) VALUES ('C')");
  db.exec("INSERT INTO stories (title, generate_template, character_id) VALUES ('S', 'tpl', 1)");
  db.exec('INSERT INTO threads (story_id) VALUES (1)');
  db.exec("INSERT INTO drafts (thread_id, version, guide_snapshot) VALUES (1, 1, '')");
  db.exec("INSERT INTO findings (draft_id, seq, paragraph, quote, category, title, explanation) VALUES (1, 1, 1, 'q', 'count', 't', 'e')");
  migrate(db);
  expect((db.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(24);
  expect(db.query('SELECT confidence FROM findings').get()).toEqual({ confidence: 'sure' });
  expect(() => db.exec("UPDATE findings SET confidence = 'maybe'")).toThrow();
  db.exec("UPDATE findings SET confidence = 'possible'");
});

test('migration 6: an untouched default editor prompt becomes the new default, a changed one is left alone', () => {
  const db = v5();
  const old = "You are the story's editor: a careful, restrained reader working with the author. You read closely and remember what the text has already established. You report real problems, not matters of taste, and you never rewrite more than is needed. When something could be deliberate, you say so briefly instead of insisting.";
  db.exec("INSERT INTO characters (name) VALUES ('C')");
  db.exec("INSERT INTO stories (title, generate_template, character_id) VALUES ('S', 'tpl', 1)");
  db.query("INSERT INTO model_settings (role, prompt) VALUES ('editor', ?)").run(old);
  db.query("INSERT INTO model_settings (role, story_id, prompt) VALUES ('editor', 1, ?)").run(old + ' Mine.');
  migrate(db);
  const rows = db.query('SELECT prompt FROM model_settings ORDER BY id').all() as { prompt: string }[];
  expect(rows[0]!.prompt).toBe(DEFAULT_EDITOR_PROMPT);
  expect(rows[1]!.prompt).toBe(old + ' Mine.');
});
