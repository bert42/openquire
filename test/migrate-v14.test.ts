import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';

const version = (db: Database) => (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;

const COUNTED = ['characters', 'character_drafts', 'generations', 'model_settings', 'connections'];

/** The row count of each table migration 14 must leave alone. */
function counts(db: Database): Record<string, number> {
  return Object.fromEntries(COUNTED.map((t) => [t, (db.query(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n]));
}

/** An in-memory database at version 13 with a character, a draft, a run and a connection. */
function buildV13Db(): Database {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 13));
  db.exec('PRAGMA user_version = 13');
  db.query("INSERT INTO connections (name, base_url, timeout_ms, extra_headers) VALUES ('C', 'http://127.0.0.1:9/v1', 1000, '{}')").run();
  db.query("INSERT INTO characters (owner_id, name) VALUES (1, 'Ilse')").run();
  db.query("INSERT INTO character_drafts (owner_id, character_id, description) VALUES (1, 1, 'Tall, grey eyes.')").run();
  db.query("INSERT INTO generations (kind, owner_id, target_id, status, request_json) VALUES ('sheet', 1, 1, 'done', '{}')").run();
  db.query("INSERT INTO model_settings (role, temperature, max_tokens, prompt) VALUES ('writer', 0.8, 24000, 'p')").run();
  return db;
}

test('migration 14 adds the picture tables and leaves every existing table untouched', () => {
  const db = buildV13Db();
  const before = counts(db);

  migrate(db, MIGRATIONS.slice(0, 14));

  expect(version(db)).toBe(14);
  const names = (db.query("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name);
  expect(names).toContain('picture_settings');
  expect(names).toContain('picture_drafts');
  expect(counts(db)).toEqual(before);
  expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  db.close();
});

test('picture settings is one row with the offered sizes, and a deleted connection clears it', () => {
  const db = buildV13Db();
  migrate(db, MIGRATIONS.slice(0, 14));

  db.query("INSERT INTO picture_settings (id, style) VALUES (1, 's')").run();
  expect(() => db.query("INSERT INTO picture_settings (id, style) VALUES (2, 's')").run()).toThrow();
  expect(() => db.query("INSERT INTO picture_settings (id, size, style) VALUES (3, 'tiny', 's')").run()).toThrow();

  const connectionId = Number(db.query("INSERT INTO connections (name, base_url, timeout_ms, extra_headers) VALUES ('P', 'http://127.0.0.1:8/v1', 1000, '{}')").run().lastInsertRowid);
  db.query('UPDATE picture_settings SET connection_id = ? WHERE id = 1').run(connectionId);
  db.query('DELETE FROM connections WHERE id = ?').run(connectionId);
  expect(db.query('SELECT connection_id FROM picture_settings WHERE id = 1').get()).toEqual({ connection_id: null });
  db.close();
});

test('a picture draft is one per character and goes with the character', () => {
  const db = buildV13Db();
  migrate(db, MIGRATIONS.slice(0, 14));

  db.query("INSERT INTO picture_drafts (character_id, prompt) VALUES (1, 'p')").run();
  expect(() => db.query("INSERT INTO picture_drafts (character_id, prompt) VALUES (1, 'q')").run()).toThrow();
  db.query('DELETE FROM characters WHERE id = 1').run();
  expect(db.query('SELECT COUNT(*) AS n FROM picture_drafts').get()).toEqual({ n: 0 });
  expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  db.close();
});
