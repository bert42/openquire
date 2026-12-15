import { Database } from 'bun:sqlite';
import { DEFAULT_BRAINSTORM_TEMPLATE, MIGRATIONS, migrate } from '../../src/lib/server/db';

/**
 * Builds a database file at the schema of migrations 1-3 (user_version 3) holding synthetic rows in every table.
 * @param path file path to create
 */
export function buildV3Db(path: string): void {
  const db = new Database(path, { create: true });
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 3));
  db.exec('PRAGMA user_version = 3');
  db.run("INSERT INTO connections (name, base_url, api_key) VALUES ('mock', 'http://127.0.0.1:1/v1', 'k')");
  db.run("INSERT INTO characters (name, connection_id, model) VALUES ('Mara', 1, 'm')");
  db.run("INSERT INTO stories (title, generate_template, brainstorm_template, character_id) VALUES ('Alpha', 'tpl', ?, 1), ('Beta', 'tpl', ?, 1)", [DEFAULT_BRAINSTORM_TEMPLATE, DEFAULT_BRAINSTORM_TEMPLATE]);
  db.run("INSERT INTO chapters (story_id, position, title, body, origin, deleted_at) VALUES (1, 1, 'One', 'body one', 'imported', NULL), (1, 2, 'Two', 'body two', 'generated', NULL), (1, 3, 'Gone', 'body gone', 'generated', datetime('now'))");
  db.run("INSERT INTO chapter_revisions (chapter_id, title, body, kind) VALUES (1, 'One', 'body one', 'create'), (3, 'Gone', 'body gone', 'delete')");
  db.run("INSERT INTO threads (story_id, guide, question, archived_at) VALUES (1, 'old guide', 'q1', datetime('now')), (1, 'guide', 'q2', NULL)");
  db.run("INSERT INTO messages (thread_id, role, content) VALUES (2, 'user', 'hello'), (2, 'assistant', 'hi there')");
  db.run("INSERT INTO drafts (thread_id, version, generated_text, edited_text, guide_snapshot) VALUES (2, 1, 'gen one', 'edited one', 'guide'), (2, 2, 'gen two', NULL, 'guide')");
  db.run("INSERT INTO generations (kind, thread_id, target_id, status, request_json, finished_at) VALUES ('draft', 2, 1, 'done', '{}', datetime('now'))");
  db.close();
}
