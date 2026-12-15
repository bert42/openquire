import { expect, test } from 'bun:test';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { chapters } from '../src/lib/server/storyline/repo';
import { stories } from '../src/lib/server/stories/repo';
import { outline } from '../src/lib/server/plan/outline';
import { useInGuide } from '../src/lib/server/plan/actions';
import { acceptDraft } from '../src/lib/server/workbench/drafts';
import { draftFromPlanCard, setPlanChapter, workbenchState } from '../src/lib/server/workbench/actions';
import { PLAN_INSTRUCTION } from '../src/lib/server/plan/prompts';
import { threads } from '../src/lib/server/workbench/threads';
import { testDb } from './helpers/db';

/** A story with a plan of two cards and its planning thread. */
function setup() {
  const db = testDb();
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'Fog' });
  const first = chapters.add(db, storyId, 'Chapter one.', 'generated');
  const thread = threads.active(db, storyId)!;
  const a = outline.add(db, storyId, { title: 'The device', beats: '- the hum\n- the key' });
  const b = outline.add(db, storyId, { title: 'A false kindness', beats: '- the stranger' });
  return { db, storyId, first, thread, a, b };
}

/** A draft on a thread with completed text. */
function draftFor(db: ReturnType<typeof testDb>, threadId: number, text = 'Accepted chapter text.'): number {
  return Number(db.query("INSERT INTO drafts (thread_id, version, generated_text, reasoning, guide_snapshot) VALUES (?, 1, ?, '', '')").run(threadId, text).lastInsertRowid);
}

test('Use in guide adds the card to the guide and marks the thread as writing it', () => {
  const { db, storyId, thread, a } = setup();
  const { guide } = useInGuide(db, LOCAL_OWNER_ID, storyId, a.id);
  expect(guide).toBe('The device\n- the hum\n- the key');
  expect(threads.get(db, thread.id)!.plan_chapter_id).toBe(a.id);
  expect(threads.get(db, thread.id)!.guide).toBe(guide);
});

test('Use in guide appends with a blank line when the guide already has text', () => {
  const { db, thread, a } = setup();
  db.query('UPDATE threads SET guide = ? WHERE id = ?').run('Keep her quiet.', thread.id);
  expect(draftFromPlanCard(db, thread.id, a.id).guide).toBe('Keep her quiet.\n\nThe device\n- the hum\n- the key');
});

test('accepting a planned thread writes the card; the fresh thread follows no card until one is used', () => {
  const { db, storyId, thread, a, b } = setup();
  setPlanChapter(db, thread.id, a.id);
  const draft = draftFor(db, thread.id);
  const { chapterId, newThreadId } = acceptDraft(db, draft);
  expect(outline.planned(db, storyId).map((c) => c.id)).toEqual([b.id]);
  expect(db.query('SELECT chapter_id FROM plan_chapters WHERE id = ?').get(a.id)).toEqual({ chapter_id: chapterId });
  expect(threads.get(db, newThreadId)!.plan_chapter_id).toBeNull();
  // the next chapter, accepted without using a card, marks none
  const second = acceptDraft(db, draftFor(db, newThreadId));
  expect(db.query('SELECT chapter_id FROM plan_chapters WHERE id = ?').get(b.id)).toEqual({ chapter_id: null });
  expect(threads.get(db, second.newThreadId)!.plan_chapter_id).toBeNull();
  expect(threads.active(db, storyId)!.id).toBe(second.newThreadId);
});

test('a card that is already written cannot be set or used; an empty card is refused', () => {
  const { db, storyId, thread, a } = setup();
  setPlanChapter(db, thread.id, a.id);
  const draft = draftFor(db, thread.id);
  const { chapterId } = acceptDraft(db, draft);
  expect(db.query('SELECT chapter_id FROM plan_chapters WHERE id = ?').get(a.id)).toEqual({ chapter_id: chapterId });
  expect(() => setPlanChapter(db, thread.id + 1, a.id)).toThrow();
  expect(() => setPlanChapter(db, threads.active(db, storyId)!.id, a.id)).toThrow(/already written/);
  expect(() => draftFromPlanCard(db, threads.active(db, storyId)!.id, a.id)).toThrow(/already written/);

  const empty = outline.add(db, storyId, { title: '', beats: '' });
  expect(() => draftFromPlanCard(db, threads.active(db, storyId)!.id, empty.id)).toThrow(/no title or beats/);
});

test('a rework thread cannot take a card, and accepting a rework does not write one', () => {
  const { db, storyId, thread, a, b } = setup();
  setPlanChapter(db, thread.id, a.id);
  const draft = draftFor(db, thread.id);
  const { chapterId } = acceptDraft(db, draft);
  const reworkThread = Number(db.query("INSERT INTO threads (story_id, kind, chapter_id) VALUES (?, 'rework', ?)").run(storyId, chapterId).lastInsertRowid);
  const reworkDraft = draftFor(db, reworkThread, 'A reworked chapter.');
  expect(() => draftFromPlanCard(db, reworkThread, b.id)).toThrow(/rework/i);
  expect(() => acceptDraft(db, reworkDraft)).toThrow(/rework/i);
  expect(db.query('SELECT chapter_id FROM plan_chapters WHERE id = ?').get(a.id)).toEqual({ chapter_id: chapterId });
  expect(db.query('SELECT chapter_id FROM plan_chapters WHERE id = ?').get(b.id)).toEqual({ chapter_id: null });
});

test('another owner cannot use a card in a guide', () => {
  const { db, storyId, a } = setup();
  expect(() => useInGuide(db, 2, storyId, a.id)).toThrow(/Story not found/);
});

test('Use in guide keeps text typed in the guide box that has not autosaved yet', () => {
  const { db, storyId, thread, a } = setup();
  db.query('UPDATE threads SET guide = ? WHERE id = ?').run('saved', thread.id);
  expect(useInGuide(db, LOCAL_OWNER_ID, storyId, a.id, 'typed just now').guide).toBe('typed just now\n\nThe device\n- the hum\n- the key');
  expect(threads.get(db, thread.id)!.guide).toBe('typed just now\n\nThe device\n- the hum\n- the key');
});

test('the Workspace is told the first planned chapter and the card its thread used', () => {
  const { db, storyId, thread, a, b } = setup();
  expect(workbenchState(db, LOCAL_OWNER_ID, storyId)!.plan).toEqual({ next: { id: a.id, number: 2, title: 'The device' }, using: null });
  useInGuide(db, LOCAL_OWNER_ID, storyId, a.id);
  expect(workbenchState(db, LOCAL_OWNER_ID, storyId)!.plan.using).toBe(a.id);
  acceptDraft(db, draftFor(db, thread.id));
  expect(workbenchState(db, LOCAL_OWNER_ID, storyId)!.plan).toEqual({ next: { id: b.id, number: 3, title: 'A false kindness' }, using: null });
  outline.remove(db, b.id);
  expect(workbenchState(db, LOCAL_OWNER_ID, storyId)!.plan).toEqual({ next: null, using: null });
});

test('Accept still works when the card the thread used was deleted, and marks none', () => {
  const { db, storyId, thread, a, b } = setup();
  useInGuide(db, LOCAL_OWNER_ID, storyId, a.id);
  outline.remove(db, a.id);
  expect(threads.get(db, thread.id)!.plan_chapter_id).toBeNull();
  acceptDraft(db, draftFor(db, thread.id));
  expect(db.query('SELECT chapter_id FROM plan_chapters WHERE id = ?').get(b.id)).toEqual({ chapter_id: null });
});

test('trashing the chapter a card led to makes the card planned again, and restoring it written again', () => {
  const { db, storyId, thread, a, b } = setup();
  useInGuide(db, LOCAL_OWNER_ID, storyId, a.id);
  const { chapterId } = acceptDraft(db, draftFor(db, thread.id));
  expect(outline.planned(db, storyId).map((c) => c.id)).toEqual([b.id]);
  db.query("UPDATE chapters SET deleted_at = datetime('now') WHERE id = ?").run(chapterId);
  expect(outline.planned(db, storyId).map((c) => c.id)).toEqual([a.id, b.id]);
  expect(workbenchState(db, LOCAL_OWNER_ID, storyId)!.plan.next!.id).toBe(a.id);
  db.query('UPDATE chapters SET deleted_at = NULL WHERE id = ?').run(chapterId);
  expect(outline.planned(db, storyId).map((c) => c.id)).toEqual([b.id]);
});

test('the planning instruction asks for three directions that continue after what is planned', () => {
  expect(PLAN_INSTRUCTION).toContain('Give 3 directions');
  expect(PLAN_INSTRUCTION).toContain('after the chapters listed under "Planned ahead"');
  expect(PLAN_INSTRUCTION).toContain('{"directions":[{"title":');
});
