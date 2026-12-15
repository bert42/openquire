import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { connections } from '../src/lib/server/connections/repo';
import { characters } from '../src/lib/server/characters/repo';
import { progress, type GuideStepKey } from '../src/lib/server/guide/progress';
import { editorSettings, writerSettings } from '../src/lib/server/models/settings';
import { chapters } from '../src/lib/server/storyline/repo';
import { stories } from '../src/lib/server/stories/repo';
import { drafts } from '../src/lib/server/workbench/drafts';
import { threads } from '../src/lib/server/workbench/threads';
import { testDb } from './helpers/db';

const OTHER = 2;
const KEYS: GuideStepKey[] = ['connection', 'models', 'character', 'story', 'generate', 'edit', 'save'];

/** The keys of the steps that are done. */
const done = (db: Database, owner = LOCAL_OWNER_ID) =>
  progress(db, owner)
    .steps.filter((s) => s.done)
    .map((s) => s.key);

/** A connection row. */
const connect = (db: Database) => connections.save(db, { name: 'local', baseUrl: 'http://localhost:1234/v1' });

/** A draft in a new story's active thread. */
function draftIn(db: Database, owner: number, title: string, generated: string, edited: string | null = null) {
  const storyId = stories.create(db, owner, { title });
  const d = drafts.create(db, threads.active(db, storyId).id, '');
  db.query('UPDATE drafts SET generated_text = ?, edited_text = ? WHERE id = ?').run(generated, edited, d.id);
  return storyId;
}

test('an empty database has nothing done', () => {
  const p = progress(testDb(), LOCAL_OWNER_ID);
  expect(p.steps.map((s) => s.key)).toEqual(KEYS);
  expect(p.steps.every((s) => !s.done)).toBe(true);
  expect(p.finished).toBe(false);
  expect(p.newestStoryId).toBeNull();
  expect(p.modelsTarget).toBe('writer');
});

test('a connection ticks the connection step alone', () => {
  const db = testDb();
  connect(db);
  expect(done(db)).toEqual(['connection']);
});

test('a character ticks without a connection, and a story ticks on its own', () => {
  const db = testDb();
  characters.create(db, LOCAL_OWNER_ID, { name: 'Ada' });
  expect(done(db)).toEqual(['character']);
  stories.create(db, LOCAL_OWNER_ID, { title: 'A' });
  expect(done(db)).toEqual(['character', 'story']);
});

test('models needs the writer and the editor, each with a connection and a model', () => {
  const db = testDb();
  const c = connect(db);
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: c, model: 'w' });
  expect(done(db)).toEqual(['connection']);
  expect(progress(db, LOCAL_OWNER_ID).modelsTarget).toBe('editor');
  editorSettings.update(db, editorSettings.global(db).id, { connection_id: c, model: '' });
  expect(done(db)).toEqual(['connection']);
  editorSettings.update(db, editorSettings.global(db).id, { model: 'e' });
  expect(done(db)).toEqual(['connection', 'models']);
});

test('a draft with generated text ticks generate but not save', () => {
  const db = testDb();
  draftIn(db, LOCAL_OWNER_ID, 'A', 'Some text.');
  expect(done(db)).toEqual(['story', 'generate']);
  expect(progress(db, LOCAL_OWNER_ID).finished).toBe(false);
});

test('an empty draft ticks nothing', () => {
  const db = testDb();
  draftIn(db, LOCAL_OWNER_ID, 'A', '');
  expect(done(db)).toEqual(['story']);
});

test('edited text ticks edit', () => {
  const db = testDb();
  draftIn(db, LOCAL_OWNER_ID, 'A', 'Some text.', 'Better text.');
  expect(done(db)).toEqual(['story', 'generate', 'edit']);
});

test('a chapter ticks generate and save, and finishes the guide', () => {
  const db = testDb();
  const s = stories.create(db, LOCAL_OWNER_ID, { title: 'A' });
  chapters.add(db, s, 'Chapter one.', 'generated');
  expect(done(db)).toEqual(['story', 'generate', 'save']);
  expect(progress(db, LOCAL_OWNER_ID).finished).toBe(true);
});

test('a chapter with two revisions ticks edit', () => {
  const db = testDb();
  const s = stories.create(db, LOCAL_OWNER_ID, { title: 'A' });
  const ch = chapters.add(db, s, 'Chapter one.', 'generated');
  chapters.update(db, ch.id, 'Chapter one, better.', new Date(Date.now() + 3_600_000), false);
  expect(done(db)).toEqual(['story', 'generate', 'edit', 'save']);
});

test('a story whose only chapter is in the trash ticks neither generate, edit nor save', () => {
  const db = testDb();
  const s = stories.create(db, LOCAL_OWNER_ID, { title: 'A' });
  const ch = chapters.add(db, s, 'Chapter one.', 'generated');
  chapters.remove(db, ch.id);
  expect(done(db)).toEqual(['story']);
  expect(progress(db, LOCAL_OWNER_ID).finished).toBe(false);
});

test("another owner's character, story, draft and chapter tick nothing", () => {
  const db = testDb();
  characters.create(db, OTHER, { name: 'Bo' });
  draftIn(db, OTHER, 'B', 'Text.', 'Edited.');
  const s = stories.create(db, OTHER, { title: 'C' });
  chapters.add(db, s, 'Chapter.', 'generated');
  const p = progress(db, LOCAL_OWNER_ID);
  expect(p.steps.every((x) => !x.done)).toBe(true);
  expect(p.newestStoryId).toBeNull();
  expect(done(db, OTHER)).toEqual(['character', 'story', 'generate', 'edit', 'save']);
});

test('newestStoryId is the later of two stories', () => {
  const db = testDb();
  stories.create(db, LOCAL_OWNER_ID, { title: 'First' });
  const second = stories.create(db, LOCAL_OWNER_ID, { title: 'Second' });
  expect(progress(db, LOCAL_OWNER_ID).newestStoryId).toBe(second);
});
