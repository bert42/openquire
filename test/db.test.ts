import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { BRAINSTORM_TEMPLATE_V2, MIGRATIONS, migrate } from '../src/lib/server/db';
import { testDb } from './helpers/db';
import { threads } from '../src/lib/server/workbench/threads';

test('migrate is idempotent and creates all tables', () => {
  const db = testDb();
  migrate(db);
  const names = db.query("SELECT name FROM sqlite_master WHERE type='table'").all().map((r: any) => r.name);
  for (const t of ['connections', 'characters', 'stories', 'chapters', 'chapter_revisions', 'threads', 'messages', 'drafts', 'generations'])
    expect(names).toContain(t);
  expect((db.query('PRAGMA user_version').get() as any).user_version).toBe(27);
});

test('migration 2 gives existing stories the brainstorm instruction and user name defaults', () => {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 1));
  db.exec('PRAGMA user_version = 1');
  db.run("INSERT INTO characters (name) VALUES ('c')");
  db.run("INSERT INTO stories (title, generate_template, character_id) VALUES ('s', 't', 1)");
  migrate(db, MIGRATIONS.slice(0, 2));
  const s = db.query('SELECT brainstorm_template, user_name FROM stories').get() as any;
  expect(s.brainstorm_template).toBe(BRAINSTORM_TEMPLATE_V2);
  expect(s.brainstorm_template).toContain("Answer as {{char}}'s co-author");
  migrate(db);
  expect(s.user_name).toBe('the author');
  expect((db.query('SELECT owner_id FROM stories').get() as any).owner_id).toBe(1);
  expect((db.query('PRAGMA user_version').get() as any).user_version).toBe(27);
});

test('migration 3 gives existing threads an empty question and keeps their messages', () => {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 2));
  db.exec('PRAGMA user_version = 2');
  db.run("INSERT INTO characters (name) VALUES ('c')");
  db.run("INSERT INTO stories (title, generate_template, character_id) VALUES ('s', 't', 1)");
  db.run("INSERT INTO threads (story_id, guide) VALUES (1, 'g')");
  db.run("INSERT INTO messages (thread_id, role, content) VALUES (1, 'user', 'old question'), (1, 'assistant', 'old answer')");
  migrate(db);
  expect(db.query('SELECT guide, question FROM threads').get()).toEqual({ guide: 'g', question: '' });
  expect(db.query('SELECT content FROM messages ORDER BY id').all()).toEqual([{ content: 'old question' }, { content: 'old answer' }]);
  expect((db.query('PRAGMA user_version').get() as any).user_version).toBe(27);
});

test('threads.active ignores an unarchived rework thread', () => {
  const db = testDb();
  db.run("INSERT INTO stories (title, generate_template) VALUES ('s', 't')");
  db.run("INSERT INTO chapters (story_id, position, title, body, origin) VALUES (1, 1, 'One', 'b', 'imported')");
  db.run("INSERT INTO threads (story_id, kind, chapter_id) VALUES (1, 'rework', 1)");
  expect(() => threads.active(db, 1)).toThrow(/no active thread/);
  db.run("INSERT INTO threads (story_id, guide) VALUES (1, 'g')");
  const active = threads.active(db, 1);
  expect(active.kind).toBe('next');
  expect(active.id).toBe(2);
});

test('foreign keys are enforced', () => {
  const db = testDb();
  expect(() => db.run("INSERT INTO chapters (story_id, position, title, body, origin) VALUES (99, 1, 't', 'b', 'imported')")).toThrow();
});

test('only one active thread per story', () => {
  const db = testDb();
  db.run("INSERT INTO stories (title, generate_template) VALUES ('s', 't')");
  db.run('INSERT INTO threads (story_id) VALUES (1)');
  expect(() => db.run('INSERT INTO threads (story_id) VALUES (1)')).toThrow();
  db.run("UPDATE threads SET archived_at = datetime('now') WHERE id = 1");
  db.run('INSERT INTO threads (story_id) VALUES (1)');
});
