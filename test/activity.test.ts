import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { createData } from '../src/lib/server/data';
import { characters } from '../src/lib/server/characters/repo';
import { stories } from '../src/lib/server/stories/repo';
import { drafts } from '../src/lib/server/workbench/drafts';
import type { GenerationKind, GenerationStatus } from '../src/lib/server/workbench/generations';
import { testDb } from './helpers/db';

/**
 * A story of the owner with its active thread.
 * @param db open database
 * @param ownerId whose story it is
 */
function story(db: Database, ownerId: number): { storyId: number; threadId: number } {
  const storyId = stories.create(db, ownerId, { title: 'The Salt Road', newCharacters: ['Ilse'] });
  const threadId = (db.query('SELECT id FROM threads WHERE story_id = ?').get(storyId) as { id: number }).id;
  return { storyId, threadId };
}

/**
 * Inserts a generation row as a run in the given state would leave it (nothing is streamed).
 * @param db open database
 * @param kind what the run writes
 * @param scope its thread, its story for a notes run, or its owner for a library run
 * @param targetId the row it writes into
 * @param status its state
 */
function generation(
  db: Database,
  kind: GenerationKind,
  scope: { threadId: number } | { storyId: number } | { ownerId: number },
  targetId: number,
  status: GenerationStatus,
): number {
  const threadId = 'threadId' in scope ? scope.threadId : null;
  const storyId = 'storyId' in scope ? scope.storyId : null;
  const ownerId = 'ownerId' in scope ? scope.ownerId : null;
  return Number(
    db
      .query("INSERT INTO generations (kind, thread_id, story_id, owner_id, target_id, status, request_json) VALUES (?, ?, ?, ?, ?, ?, '{}')")
      .run(kind, threadId, storyId, ownerId, targetId, status).lastInsertRowid,
  );
}

test('activity.live lists the owner\'s pending and streaming runs, newest first, each with where it shows', async () => {
  const db = testDb();
  const d = createData(db, {});
  const { storyId, threadId } = story(db, 1);
  const draft = drafts.create(db, threadId, 'a guide');
  const messageId = Number(db.query("INSERT INTO messages (thread_id, role) VALUES (?, 'assistant')").run(threadId).lastInsertRowid);
  const checkId = Number(db.query('INSERT INTO checks (draft_id, step_id) VALUES (?, 0)').run(draft.id).lastInsertRowid);
  const rewriteId = Number(
    db.query("INSERT INTO rewrites (draft_id, step_id, from_par, to_par, original, instruction) VALUES (?, 0, 1, 1, 'Old.', 'Shorter.')").run(draft.id).lastInsertRowid,
  );
  const runId = Number(db.query("INSERT INTO notes_runs (story_id, kind) VALUES (?, 'distill')").run(storyId).lastInsertRowid);

  const brainstorm = generation(db, 'brainstorm', { threadId }, messageId, 'streaming');
  const written = generation(db, 'draft', { threadId }, draft.id, 'pending');
  const check = generation(db, 'check', { threadId }, checkId, 'streaming');
  const rewrite = generation(db, 'rewrite', { threadId }, rewriteId, 'pending');
  const notes = generation(db, 'notes', { storyId }, runId, 'streaming');

  expect(await d.activity.live(1)).toEqual([
    { id: notes, kind: 'notes', href: `/stories/${storyId}/notes` },
    { id: rewrite, kind: 'rewrite', href: `/review/${draft.id}` },
    { id: check, kind: 'check', href: `/review/${draft.id}` },
    { id: written, kind: 'draft', href: `/stories/${storyId}` },
    { id: brainstorm, kind: 'brainstorm', href: `/stories/${storyId}` },
  ]);
});

test('activity.live leaves out finished runs and other owners\' runs', async () => {
  const db = testDb();
  const d = createData(db, {});
  const mine = story(db, 1);
  const theirs = story(db, 2);
  const myDraft = drafts.create(db, mine.threadId, 'a guide');
  const theirDraft = drafts.create(db, theirs.threadId, 'a guide');
  for (const status of ['done', 'error', 'aborted'] as const) generation(db, 'draft', { threadId: mine.threadId }, myDraft.id, status);
  const theirRun = generation(db, 'draft', { threadId: theirs.threadId }, theirDraft.id, 'streaming');
  const theirNotes = Number(db.query("INSERT INTO notes_runs (story_id, kind) VALUES (?, 'distill')").run(theirs.storyId).lastInsertRowid);
  generation(db, 'notes', { storyId: theirs.storyId }, theirNotes, 'pending');

  expect(await d.activity.live(1)).toEqual([]);
  expect((await d.activity.live(2)).map((r) => r.id)[1]).toBe(theirRun);
  expect(await d.activity.live(3)).toEqual([]);
});

test('a live sheet run appears for its owner at the new-draft or character page, not for another owner', async () => {
  const db = testDb();
  const d = createData(db, {});
  const characterId = characters.create(db, 1, { name: 'Ilse' });
  const newDraft = Number(db.query("INSERT INTO character_drafts (owner_id, description) VALUES (1, 'A retired lighthouse keeper.')").run().lastInsertRowid);
  const expansionDraft = Number(
    db.query("INSERT INTO character_drafts (owner_id, character_id, description) VALUES (1, ?, 'Make her colder.')").run(characterId).lastInsertRowid,
  );
  const theirDraft = Number(db.query("INSERT INTO character_drafts (owner_id, description) VALUES (2, 'A thief.')").run().lastInsertRowid);

  const sheetNew = generation(db, 'sheet', { ownerId: 1 }, newDraft, 'streaming');
  const sheetExpansion = generation(db, 'sheet', { ownerId: 1 }, expansionDraft, 'pending');
  const theirs = generation(db, 'sheet', { ownerId: 2 }, theirDraft, 'streaming');

  expect(await d.activity.live(1)).toEqual([
    { id: sheetExpansion, kind: 'sheet', href: `/characters/${characterId}` },
    { id: sheetNew, kind: 'sheet', href: `/characters/new?draft=${newDraft}` },
  ]);
  expect(await d.activity.live(2)).toEqual([{ id: theirs, kind: 'sheet', href: `/characters/new?draft=${theirDraft}` }]);
  expect(await d.activity.live(3)).toEqual([]);
});

test('a live sheet run whose draft went with its deleted character is not listed', async () => {
  const db = testDb();
  const d = createData(db, {});
  const characterId = characters.create(db, 1, { name: 'Ilse' });
  const draftId = Number(db.query("INSERT INTO character_drafts (owner_id, character_id, description) VALUES (1, ?, '')").run(characterId).lastInsertRowid);
  generation(db, 'sheet', { ownerId: 1 }, draftId, 'streaming');
  expect(await d.activity.live(1)).toHaveLength(1);
  db.query('DELETE FROM characters WHERE id = ?').run(characterId);
  expect(await d.activity.live(1)).toEqual([]);
});

test('a live picture run appears for its owner at the character page, and one with no draft is left out', async () => {
  const db = testDb();
  const d = createData(db, {});
  const characterId = characters.create(db, 1, { name: 'Ilse' });
  const draftId = Number(db.query("INSERT INTO picture_drafts (character_id, prompt) VALUES (?, 'A keeper.')").run(characterId).lastInsertRowid);
  const picture = generation(db, 'picture', { ownerId: 1 }, draftId, 'streaming');

  expect(await d.activity.live(1)).toEqual([{ id: picture, kind: 'picture', href: `/characters/${characterId}` }]);
  expect(await d.activity.live(2)).toEqual([]);

  db.query('DELETE FROM picture_drafts WHERE id = ?').run(draftId);
  expect(await d.activity.live(1)).toEqual([]);
});
