import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';

const version = (db: Database) => (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;

test('migration 12 adds looks, empty for every character already in the library', () => {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 11));
  db.exec(`
    INSERT INTO characters (id, owner_id, name, personality, voice, tags) VALUES
      (1, 1, 'Mara', 'Keeper of the light.', 'Clipped.', '[]'),
      (2, 1, 'Ben', '', '', '[]');
  `);
  const before = (db.query('SELECT COUNT(*) AS n FROM characters').get() as { n: number }).n;

  migrate(db, MIGRATIONS.slice(0, 12));

  expect(version(db)).toBe(12);
  expect((db.query('SELECT COUNT(*) AS n FROM characters').get() as { n: number }).n).toBe(before);
  expect(db.query('SELECT id, looks FROM characters ORDER BY id').all()).toEqual([
    { id: 1, looks: '' },
    { id: 2, looks: '' },
  ]);
  db.close();
});
