import { Database } from 'bun:sqlite';
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { MIGRATIONS, migrate } from '../src/lib/server/db';
import { getGeneration, startGeneration, subscribe } from '../src/lib/server/workbench/generations';
import { contextFor } from '../src/lib/server/workbench/threads';
import { startMockOpenAI } from './helpers/mock-openai';

setDefaultTimeout(20_000);
const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const version = (db: Database) => (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;

/** A v8 database with one story, its character (whose settings become the writer's), notes and one chapter. */
function buildV8Db(baseUrl: string): Database {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, MIGRATIONS.slice(0, 8));
  db.exec('PRAGMA user_version = 8');
  db.exec(`
    INSERT INTO connections (id, name, base_url) VALUES (1, 'Mock', '${baseUrl}');
    INSERT INTO characters (id, name, description, system_prompt, connection_id, model, temperature, max_tokens, reasoning_effort, context_length) VALUES
      (1, 'Mara', 'Keeper of the light.', 'You are the writer.', 1, 'writer-model', 0.7, 500, 'medium', 1000);
    INSERT INTO stories (id, title, generate_template, character_id, owner_id, notes) VALUES
      (1, 'The Ledger', 'Write {n}.', 1, 1, 'N');
    INSERT INTO threads (id, story_id) VALUES (1, 1);
    INSERT INTO chapters (id, story_id, position, title, body, origin) VALUES (1, 1, 1, 'One', 'C1', 'imported');
    INSERT INTO drafts (id, thread_id, version, guide_snapshot, generated_text) VALUES (1, 1, 1, 'g', '');
  `);
  return db;
}

test('migration keeps the stored generate request byte for byte except ## Character becomes ## Cast with a member heading, and the title line is added', async () => {
  const m = startMockOpenAI({ chat: () => ({ stream: [{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }] }) });
  stops.push(m.stop);
  const db = buildV8Db(m.url);
  migrate(db);
  expect(version(db)).toBe(27);
  const request = contextFor(db, 1, { kind: 'generate', guide: 'G', template: 'Write {n}.\n\nGUIDE:\n{guide}' }, {});
  const generationId = startGeneration(db, {
    scope: { threadId: 1 },
    target: { kind: 'draft', draftId: 1 },
    conn: request.conn,
    params: request.request.params,
    onEnd: () => {},
  });
  await new Promise<void>((resolve) => subscribe(db, generationId, { onDelta() {}, onEnd: () => resolve() }));
  // the request as the old code built it (a literal, from the same data)
  const oldSystem = 'You are the writer.\n\n## Character\nKeeper of the light.\n\n## Story notes\nN';
  const newSystem = oldSystem.replace('## Character\nKeeper of the light.', 'Story title: The Ledger\n\n## Cast\n\n### Mara\nKeeper of the light.');
  const stored = JSON.parse(getGeneration(db, generationId)!.request_json!).messages;
  expect(stored).toEqual([
    { role: 'system', content: newSystem },
    { role: 'assistant', content: 'C1' },
    { role: 'user', content: 'Write 2.\n\nGUIDE:\nG' },
  ]);
  expect([stored.length, JSON.parse(getGeneration(db, generationId)!.request_json!).model]).toEqual([3, 'writer-model']);
  db.close();
});
