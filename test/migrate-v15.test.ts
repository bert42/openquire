import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { BRAINSTORM_TEMPLATE_V10, BRAINSTORM_TEMPLATE_V15, BRAINSTORM_TEMPLATE_V2, DEFAULT_BRAINSTORM_TEMPLATE, MIGRATIONS, migrate } from '../src/lib/server/db';

const version = (db: Database) => (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;

test('migration 15 gives the firmer brainstorm instruction to stories on an unchanged earlier default, and leaves an edited one alone', () => {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 14));
  const add = db.query('INSERT INTO stories (id, title, generate_template, brainstorm_template, owner_id) VALUES (?, ?, ?, ?, 1)');
  add.run(1, 'Oldest', 'tpl', BRAINSTORM_TEMPLATE_V2);
  add.run(2, 'Newer', 'tpl', BRAINSTORM_TEMPLATE_V10);
  add.run(3, 'Edited', 'tpl', 'Talk it through with me, briefly.');
  add.run(4, 'Blank', 'tpl', '');

  migrate(db, MIGRATIONS.slice(0, 15));

  expect(version(db)).toBe(15);
  expect(db.query('SELECT id, title, generate_template, brainstorm_template FROM stories ORDER BY id').all()).toEqual([
    { id: 1, title: 'Oldest', generate_template: 'tpl', brainstorm_template: BRAINSTORM_TEMPLATE_V15 },
    { id: 2, title: 'Newer', generate_template: 'tpl', brainstorm_template: BRAINSTORM_TEMPLATE_V15 },
    { id: 3, title: 'Edited', generate_template: 'tpl', brainstorm_template: 'Talk it through with me, briefly.' },
    { id: 4, title: 'Blank', generate_template: 'tpl', brainstorm_template: '' },
  ]);
  db.close();
});

test('the instruction says that a detailed message is not a request to write the chapter', () => {
  expect(DEFAULT_BRAINSTORM_TEMPLATE).toBe(BRAINSTORM_TEMPLATE_V15);
  expect(DEFAULT_BRAINSTORM_TEMPLATE).toContain('planning conversation between chapters');
  expect(DEFAULT_BRAINSTORM_TEMPLATE).toContain('however detailed the message is');
});
