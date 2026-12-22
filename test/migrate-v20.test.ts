import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';
import { DEFAULT_GENERATE_TEMPLATE } from '../src/lib/server/stories/repo';

const OLD = 'Write Chapter {n} of the story, following the guide below. Begin with a heading in the form "# Chapter {n} · <title>".\n\nGUIDE:\n{guide}';

test('migration 20 moves stories on the old default generate instruction to the new one and leaves changed ones alone', () => {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 19));
  db.query("INSERT INTO stories (id, title, generate_template, owner_id) VALUES (1, 'Fog', ?, 1)").run(OLD);
  db.query("INSERT INTO stories (id, title, generate_template, owner_id) VALUES (2, 'Tide', 'Write {n} my way. {guide}', 1)").run();

  migrate(db);

  expect((db.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(26);
  expect(db.query('SELECT generate_template AS t FROM stories WHERE id = 1').get()).toEqual({ t: DEFAULT_GENERATE_TEMPLATE });
  expect(db.query('SELECT generate_template AS t FROM stories WHERE id = 2').get()).toEqual({ t: 'Write {n} my way. {guide}' });
  expect(DEFAULT_GENERATE_TEMPLATE).not.toContain('Chapter {n} ·');
  db.close();
});
