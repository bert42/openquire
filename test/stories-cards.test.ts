import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { cast } from '../src/lib/server/cast/repo';
import { characters } from '../src/lib/server/characters/repo';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { drafts } from '../src/lib/server/workbench/drafts';
import { threads } from '../src/lib/server/workbench/threads';
import { testDb } from './helpers/db';

const OWNER = LOCAL_OWNER_ID;

/** The active next-chapter thread of a story. */
const activeThread = (db: Database, storyId: number) => threads.active(db, storyId);

/** Moves every source of "last worked on" into the past, so a single newer one stands out. */
function ageEverything(db: Database): void {
  db.query("UPDATE stories SET updated_at = '2025-01-01 00:00:00'").run();
  db.query("UPDATE chapters SET created_at = '2025-01-01 00:00:00', updated_at = '2025-01-01 00:00:00'").run();
  for (const t of ['chapter_revisions', 'generations', 'drafts', 'draft_steps']) db.query(`UPDATE ${t} SET created_at = '2025-01-01 00:00:00'`).run();
}

test('cards count the chapters outside the trash and name the cast in cast order', () => {
  const db = testDb();
  const id = stories.create(db, OWNER, { title: 'Ledger', newCharacters: ['Mara Quill'] });
  chapters.add(db, id, '# One\n\nA', 'imported');
  chapters.add(db, id, '# Two\n\nB', 'imported');
  const gone = chapters.add(db, id, '# Three\n\nC', 'imported');
  db.query("UPDATE chapters SET deleted_at = datetime('now') WHERE id = ?").run(gone.id);
  const [card] = stories.cards(db, OWNER);
  expect(card).toMatchObject({ id, title: 'Ledger', cast: [expect.objectContaining({ name: 'Mara Quill' })], chapters: 2, draft: false });
  expect(card!.workedAt).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  const ewan = characters.create(db, OWNER, { name: 'Ewan Hale' });
  cast.add(db, id, ewan);
  expect(stories.cards(db, OWNER)[0]!.cast.map((c) => c.name)).toEqual(['Mara Quill', 'Ewan Hale']);
  // a story whose cast is empty still has its card
  cast.remove(db, id, cast.list(db, id)[0]!.characterId);
  cast.remove(db, id, ewan);
  expect(stories.cards(db, OWNER).map((c) => [c.id, c.cast])).toEqual([[id, []]]);
});

test('card is one story card: the same row cards gives, null for another owner or a missing story', () => {
  const db = testDb();
  const id = stories.create(db, OWNER, { title: 'Ledger', newCharacters: ['Mara Quill'] });
  stories.create(db, OWNER, { title: 'Other', newCharacters: ['Ewan Hale'] });
  chapters.add(db, id, '# One\n\nA', 'imported');
  expect(stories.card(db, OWNER, id)).toEqual(stories.cards(db, OWNER).find((c) => c.id === id)!);
  expect(stories.card(db, OWNER + 1, id)).toBeNull();
  expect(stories.card(db, OWNER, id + 100)).toBeNull();
});

test('draft is the open next-chapter thread having a selected draft', () => {
  const db = testDb();
  const id = stories.create(db, OWNER, { title: 'A', newCharacters: ['M'] });
  const thread = activeThread(db, id);
  expect(stories.cards(db, OWNER)[0]!.draft).toBe(false);
  drafts.create(db, thread.id, 'guide');
  expect(stories.cards(db, OWNER)[0]!.draft).toBe(true);
  // an archived thread's draft does not count
  db.query("UPDATE threads SET archived_at = datetime('now') WHERE id = ?").run(thread.id);
  db.query('INSERT INTO threads (story_id) VALUES (?)').run(id);
  expect(stories.cards(db, OWNER)[0]!.draft).toBe(false);
  // a rework thread does not count either
  const ch = chapters.add(db, id, '# One\n\nA', 'imported');
  db.query("INSERT INTO threads (story_id, kind, chapter_id, selected_draft_id) VALUES (?, 'rework', ?, ?)").run(id, ch.id, thread.selected_draft_id);
  expect(stories.cards(db, OWNER)[0]!.draft).toBe(false);
});

test('workedAt follows the newest of the story, its chapters, revisions, generations and draft steps', () => {
  const db = testDb();
  const id = stories.create(db, OWNER, { title: 'A', newCharacters: ['M'] });
  const ch = chapters.add(db, id, '# One\n\nA', 'imported');
  const thread = activeThread(db, id);
  const draft = drafts.create(db, thread.id, 'guide');

  // start with everything old, then move one source at a time
  ageEverything(db);
  const workedAt = () => stories.cards(db, OWNER)[0]!.workedAt;

  db.query("UPDATE stories SET updated_at = '2026-01-02 00:00:00' WHERE id = ?").run(id);
  expect(workedAt()).toBe('2026-01-02 00:00:00');

  db.query("UPDATE chapters SET updated_at = '2026-01-03 00:00:00' WHERE id = ?").run(ch.id);
  expect(workedAt()).toBe('2026-01-03 00:00:00');

  db.query("UPDATE chapter_revisions SET created_at = '2026-01-04 00:00:00' WHERE chapter_id = ?").run(ch.id);
  expect(workedAt()).toBe('2026-01-04 00:00:00');

  db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json, created_at) VALUES ('brainstorm', ?, 1, 'done', '{}', '2026-01-05 00:00:00')").run(thread.id);
  expect(workedAt()).toBe('2026-01-05 00:00:00');

  db.query("INSERT INTO generations (kind, story_id, target_id, status, request_json, created_at) VALUES ('notes', ?, 1, 'done', '{}', '2026-01-06 00:00:00')").run(id);
  expect(workedAt()).toBe('2026-01-06 00:00:00');

  db.query("INSERT INTO draft_steps (draft_id, seq, origin_seq, kind, text, created_at) VALUES (?, 1, 1, 'generated', 't', '2026-01-07 00:00:00')").run(draft.id);
  expect(workedAt()).toBe('2026-01-07 00:00:00');
});

test('cards are newest first and never show another owner', () => {
  const db = testDb();
  const older = stories.create(db, OWNER, { title: 'Older', newCharacters: ['M'] });
  const newer = stories.create(db, OWNER, { title: 'Newer', newCharacters: ['M'] });
  const foreign = stories.create(db, OWNER + 1, { title: 'Foreign', newCharacters: ['M'] });
  db.query("UPDATE stories SET updated_at = '2026-01-01 00:00:00' WHERE id = ?").run(older);
  db.query("UPDATE stories SET updated_at = '2026-02-01 00:00:00' WHERE id = ?").run(newer);
  db.query("UPDATE stories SET updated_at = '2026-03-01 00:00:00' WHERE id = ?").run(foreign);
  expect(stories.cards(db, OWNER).map((c) => c.id)).toEqual([newer, older]);
  expect(stories.cards(db, OWNER + 1).map((c) => c.id)).toEqual([foreign]);
  expect(stories.cards(db, OWNER).some((c) => c.id === foreign)).toBe(false);
});
