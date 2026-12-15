import { describe, expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { steps } from '../src/lib/server/review/steps';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { revertDraft, saveDraftEdit } from '../src/lib/server/workbench/actions';
import { currentText, drafts } from '../src/lib/server/workbench/drafts';
import { testDb } from './helpers/db';

/** A draft with the given generated text (and optional hand edit) in the story's next-chapter thread. */
function makeDraft(generated: string, edited: string | null = null, rework = false): { db: Database; id: number } {
  const db = testDb();
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'T', newCharacters: ['Mara'] });
  let threadId: number;
  if (rework) {
    const ch = chapters.add(db, storyId, 'Body', 'imported');
    threadId = Number(db.query("INSERT INTO threads (story_id, kind, chapter_id) VALUES (?, 'rework', ?)").run(storyId, ch.id).lastInsertRowid);
  } else {
    threadId = (db.query('SELECT id FROM threads WHERE story_id = ?').get(storyId) as { id: number }).id;
  }
  const draft = drafts.create(db, threadId, '');
  db.query('UPDATE drafts SET generated_text = ?, edited_text = ? WHERE id = ?').run(generated, edited, draft.id);
  return { db, id: draft.id };
}

const kinds = (db: Database, id: number): string[] => steps.list(db, id).map((s) => s.kind);

describe('ensure', () => {
  test('a generated draft gets one step', () => {
    const { db, id } = makeDraft('Gen');
    const list = steps.list(db, id);
    expect(list.map((s) => [s.seq, s.origin_seq, s.kind, s.text])).toEqual([[1, 1, 'generated', 'Gen']]);
  });

  test('an edited draft gets generated plus edit', () => {
    const { db, id } = makeDraft('Gen', 'Mine');
    expect(steps.list(db, id).map((s) => [s.seq, s.kind, s.text])).toEqual([[1, 'generated', 'Gen'], [2, 'edit', 'Mine']]);
  });

  test('an edit equal to the generated text adds no second step', () => {
    const { db, id } = makeDraft('Gen', 'Gen');
    expect(kinds(db, id)).toEqual(['generated']);
  });

  test('a rework thread seeds the first step', () => {
    const { db, id } = makeDraft('Gen', null, true);
    expect(kinds(db, id)).toEqual(['seeded']);
  });

  test('running twice changes nothing', () => {
    const { db, id } = makeDraft('Gen', 'Mine');
    steps.ensure(db, id);
    steps.ensure(db, id);
    expect(steps.list(db, id).length).toBe(2);
  });
});

describe('record', () => {
  test('adds seq + 1 and updates edited_text', () => {
    const { db, id } = makeDraft('Gen');
    const s = steps.record(db, id, 'patch', 'New', { note: 'fix' });
    expect([s.seq, s.origin_seq, s.kind, s.note]).toEqual([2, 2, 'patch', 'fix']);
    expect(drafts.get(db, id)!.edited_text).toBe('New');
    expect(currentText(drafts.get(db, id)!)).toBe('New');
  });

  test('recording the generated text clears edited_text', () => {
    const { db, id } = makeDraft('Gen');
    steps.record(db, id, 'edit', 'New');
    steps.record(db, id, 'rewrite', 'Gen');
    expect(drafts.get(db, id)!.edited_text).toBeNull();
    expect(steps.latest(db, id).text).toBe('Gen');
  });

  test('identical text adds nothing and returns the latest', () => {
    const { db, id } = makeDraft('Gen');
    const s = steps.record(db, id, 'edit', 'Gen');
    expect(s.seq).toBe(1);
    expect(steps.list(db, id).length).toBe(1);
  });

  test('coalesce overwrites a young edit, adds after 5 minutes, never merges into another kind', () => {
    const { db, id } = makeDraft('Gen');
    const t0 = new Date('2026-01-01T10:00:00Z');
    steps.record(db, id, 'edit', 'a', { now: t0, coalesce: true });
    steps.record(db, id, 'edit', 'ab', { now: new Date(t0.getTime() + 60_000), coalesce: true });
    expect(steps.list(db, id).map((s) => s.text)).toEqual(['Gen', 'ab']);
    steps.record(db, id, 'edit', 'abc', { now: new Date(t0.getTime() + 6 * 60_000), coalesce: true });
    expect(steps.list(db, id).map((s) => s.text)).toEqual(['Gen', 'ab', 'abc']);
    steps.record(db, id, 'patch', 'abcd', { now: new Date(t0.getTime() + 6 * 60_000 + 1000) });
    steps.record(db, id, 'edit', 'abcde', { now: new Date(t0.getTime() + 6 * 60_000 + 2000), coalesce: true });
    expect(kinds(db, id)).toEqual(['generated', 'edit', 'edit', 'patch', 'edit']);
    expect(drafts.get(db, id)!.edited_text).toBe('abcde');
  });

  test('an edit is not merged into a young edit step that a check read; that step keeps its text', () => {
    const { db, id } = makeDraft('Gen');
    const t0 = new Date();
    const read = steps.record(db, id, 'edit', 'a', { now: t0, coalesce: true });
    db.query('INSERT INTO checks (draft_id, step_id) VALUES (?, ?)').run(id, read.id);
    const next = steps.record(db, id, 'edit', 'ab', { now: new Date(t0.getTime() + 60_000), coalesce: true });
    expect(next.id).not.toBe(read.id);
    expect(steps.list(db, id).map((s) => [s.seq, s.kind, s.text])).toEqual([[1, 'generated', 'Gen'], [2, 'edit', 'a'], [3, 'edit', 'ab']]);
    // the step after it is unread, so edits merge into it again
    steps.record(db, id, 'edit', 'abc', { now: new Date(t0.getTime() + 120_000), coalesce: true });
    expect(steps.list(db, id).map((s) => s.text)).toEqual(['Gen', 'a', 'abc']);
  });

  test('an edit is not merged into a young edit step that a rewrite read', () => {
    const { db, id } = makeDraft('Gen');
    const t0 = new Date();
    const read = steps.record(db, id, 'edit', 'a', { now: t0, coalesce: true });
    db.query("INSERT INTO rewrites (draft_id, step_id, from_par, to_par, original, instruction, state) VALUES (?, ?, 1, 1, 'a', '', 'discarded')").run(id, read.id);
    steps.record(db, id, 'edit', 'ab', { now: new Date(t0.getTime() + 60_000), coalesce: true });
    expect(steps.list(db, id).map((s) => s.text)).toEqual(['Gen', 'a', 'ab']);
  });

  test('without coalesce every edit is a step', () => {
    const { db, id } = makeDraft('Gen');
    steps.record(db, id, 'edit', 'a');
    steps.record(db, id, 'edit', 'ab');
    expect(steps.list(db, id).length).toBe(3);
  });
});

describe('goBack', () => {
  test('records a back step with the target text and origin', () => {
    const { db, id } = makeDraft('Gen');
    const a = steps.record(db, id, 'edit', 'A');
    steps.record(db, id, 'patch', 'B');
    const back = steps.goBack(db, id, a.id);
    expect([back.seq, back.origin_seq, back.kind, back.text]).toEqual([4, 2, 'back', 'A']);
    expect(drafts.get(db, id)!.edited_text).toBe('A');
  });

  test('going back to a back step keeps the original origin', () => {
    const { db, id } = makeDraft('Gen');
    const a = steps.record(db, id, 'edit', 'A');
    steps.record(db, id, 'patch', 'B');
    const back = steps.goBack(db, id, a.id);
    steps.record(db, id, 'patch', 'C');
    const again = steps.goBack(db, id, back.id);
    expect([again.origin_seq, again.text]).toEqual([2, 'A']);
  });

  test("refuses another draft's step", () => {
    const one = makeDraft('Gen');
    const two = makeDraft('Other');
    const foreign = steps.latest(two.db, two.id);
    expect(() => steps.goBack(one.db, one.id, foreign.id)).toThrow(Error);
    expect(() => steps.goBack(one.db, one.id, 99999)).toThrow(Error);
  });
});

describe('workbench actions go through the history', () => {
  test('saveDraftEdit then revertDraft leaves generated, edit, back', () => {
    const { db, id } = makeDraft('Gen');
    saveDraftEdit(db, id, 'Mine');
    revertDraft(db, id);
    expect(kinds(db, id)).toEqual(['generated', 'edit', 'back']);
    expect(drafts.get(db, id)!.edited_text).toBeNull();
    expect(steps.latest(db, id).note).toBe('Reverted to generated');
  });
});
