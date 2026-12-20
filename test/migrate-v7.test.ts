import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';

const version = (db: Database) => (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;

/** An in-memory database at the schema of migrations 1-7 (user_version 7) with one saved connection. */
function buildV7Db(): Database {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 7));
  db.exec('PRAGMA user_version = 7');
  db.run("INSERT INTO connections (name, base_url) VALUES ('Mock', 'http://127.0.0.1:1/v1')");
  return db;
}

test('migration 8 adds the stored test outcome, untested for existing connections', () => {
  const db = buildV7Db();
  migrate(db);
  expect(version(db)).toBe(23);
  expect(db.query('SELECT test_status, tested_at, model_count, test_error FROM connections').get()).toEqual({
    test_status: null,
    tested_at: null,
    model_count: null,
    test_error: null,
  });
  db.close();
});

test('migration 8 refuses a test status other than works or failing', () => {
  const db = buildV7Db();
  migrate(db);
  db.run("UPDATE connections SET test_status = 'works' WHERE id = 1");
  db.run("UPDATE connections SET test_status = 'failing' WHERE id = 1");
  expect(() => db.run("UPDATE connections SET test_status = 'maybe' WHERE id = 1")).toThrow();
  db.close();
});
