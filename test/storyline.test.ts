import { expect, test } from 'bun:test';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import { restoreRevision, saveChapter } from '../src/lib/server/services';
import { stories } from '../src/lib/server/stories/repo';
import { chapterNumber, chapters } from '../src/lib/server/storyline/repo';
import { testDb } from './helpers/db';

const OWNER = LOCAL_OWNER_ID;

function setup() {
  const db = testDb();
  const sid = stories.create(db, OWNER, { title: 'T', newCharacters: ['Mara'] });
  return { db, sid };
}
const positions = (db: ReturnType<typeof testDb>, sid: number) => chapters.list(db, sid).map((c) => c.position);
const titles = (db: ReturnType<typeof testDb>, sid: number) => chapters.list(db, sid).map((c) => c.title);

/**
 * Runs fn and returns the UserError it throws; fails the test when it throws anything else or nothing.
 * @param fn the call expected to be refused
 */
function refusal(fn: () => unknown): UserError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(UserError);
    return e as UserError;
  }
  throw new Error('expected a UserError, nothing was thrown');
}

test('headingless chapter gets fallback title from position', () => {
  const { db, sid } = setup();
  chapters.add(db, sid, '# One\n\na', 'imported');
  const b = chapters.add(db, sid, 'plain prose', 'generated');
  expect(titles(db, sid)).toEqual(['One', 'Chapter 2']);
  expect(b.origin).toBe('generated');
});

test('move keeps positions dense', () => {
  const { db, sid } = setup();
  const [a, b, c] = ['# A', '# B', '# C'].map((t) => chapters.add(db, sid, t, 'imported'));
  chapters.move(db, c!.id, 'up');
  expect(titles(db, sid)).toEqual(['A', 'C', 'B']);
  chapters.move(db, a!.id, 'up');
  chapters.move(db, b!.id, 'down');
  expect(titles(db, sid)).toEqual(['A', 'C', 'B']);
  expect(positions(db, sid)).toEqual([1, 2, 3]);
});

test('remove is soft, restore appends, positions dense', () => {
  const { db, sid } = setup();
  const [a, b] = ['# A', 'plain'].map((t) => chapters.add(db, sid, t, 'imported'));
  chapters.add(db, sid, '# C', 'imported');
  chapters.remove(db, a!.id);
  expect(chapters.list(db, sid).map((x) => [x.title, x.position])).toEqual([
    ['Chapter 1', 1],
    ['C', 2],
  ]);
  expect(chapters.get(db, a!.id)!.body).toBe('# A');
  expect(chapters.trashed(db, sid).map((x) => x.id)).toEqual([a!.id]);
  chapters.restore(db, a!.id);
  expect(titles(db, sid)).toEqual(['Chapter 1', 'C', 'A']);
  expect(positions(db, sid)).toEqual([1, 2, 3]);
  expect(chapters.revisions(db, a!.id).map((r) => r.kind)).toEqual(['create', 'delete', 'restore']);
  expect(b!.id).toBeGreaterThan(0);
});

test('edits within 5 minutes coalesce, later edit adds revision', () => {
  const { db, sid } = setup();
  const ch = chapters.add(db, sid, '# Orig\n\noriginal', 'imported');
  const t0 = new Date('2026-12-10T10:00:00Z');
  chapters.update(db, ch.id, '# Orig\n\nfirst', t0);
  chapters.update(db, ch.id, '# New\n\nsecond', new Date(t0.getTime() + 2 * 60_000));
  let revs = chapters.revisions(db, ch.id);
  expect(revs.map((r) => r.kind)).toEqual(['create', 'edit']);
  expect(revs[1]!.body).toBe('# New\n\nsecond');
  expect(revs[1]!.title).toBe('New');
  chapters.update(db, ch.id, '# New\n\nthird', new Date(t0.getTime() + 6 * 60_000));
  revs = chapters.revisions(db, ch.id);
  expect(revs.map((r) => r.kind)).toEqual(['create', 'edit', 'edit']);
  expect(revs[0]!.body).toBe('# Orig\n\noriginal');
  expect(revs[1]!.body).toBe('# New\n\nsecond');
  expect(chapters.get(db, ch.id)!.title).toBe('New');
});

test('chapterNumber ignores deleted chapters', () => {
  const { db, sid } = setup();
  expect(chapterNumber(db, sid)).toBe(1);
  const a = chapters.add(db, sid, '# A', 'imported');
  chapters.add(db, sid, '# B', 'imported');
  expect(chapterNumber(db, sid)).toBe(3);
  chapters.remove(db, a.id);
  expect(chapterNumber(db, sid)).toBe(2);
});

test('chapter operations: autosave, move, delete, trash, restore, revisions', () => {
  const { db, sid } = setup();
  const a = chapters.add(db, sid, '# A\n\n<script>alert(1)</script> text', 'imported');
  const b = chapters.add(db, sid, '# B\n\nbee', 'imported');

  saveChapter(db, OWNER, a.id, '# A2\n\nnew');
  expect(chapters.get(db, a.id)!.title).toBe('A2');

  chapters.move(db, b.id, 'up');
  expect(chapters.list(db, sid).map((c) => c.id)).toEqual([b.id, a.id]);

  chapters.remove(db, a.id);
  expect(chapters.list(db, sid).map((c) => c.id)).toEqual([b.id]);
  expect(chapters.trashed(db, sid).map((c) => c.title)).toEqual(['A2']);
  chapters.restore(db, a.id);
  expect(chapters.list(db, sid).map((c) => c.id)).toEqual([b.id, a.id]);

  const first = chapters.revisions(db, a.id)[0]!;
  restoreRevision(db, OWNER, a.id, first.id);
  expect(chapters.get(db, a.id)!.body).toBe('# A\n\n<script>alert(1)</script> text');
  // the text that was current before the restore (autosaved seconds earlier) must survive as a revision
  expect(chapters.revisions(db, a.id).some((r) => r.body === '# A2\n\nnew')).toBe(true);
  expect(refusal(() => saveChapter(db, OWNER, 9999, 'x')).message).toBe('Chapter not found');
});

test('restoring an old revision right after an autosave keeps the autosaved text', () => {
  const { db, sid } = setup();
  const ch = chapters.add(db, sid, '# Orig\n\noriginal', 'imported');
  chapters.update(db, ch.id, '# Orig\n\nlatest autosave');
  const create = chapters.revisions(db, ch.id)[0]!;
  restoreRevision(db, OWNER, ch.id, create.id);
  const revs = chapters.revisions(db, ch.id);
  expect(chapters.get(db, ch.id)!.body).toBe('# Orig\n\noriginal');
  expect(revs.map((r) => r.body)).toContain('# Orig\n\nlatest autosave');
  expect(revs.map((r) => r.kind)).toEqual(['create', 'edit', 'edit']);
});

test('restoring a revision refuses a missing chapter or revision', () => {
  const { db, sid } = setup();
  const ch = chapters.add(db, sid, '# Orig\n\noriginal', 'imported');
  const other = chapters.add(db, sid, '# Other', 'imported');
  chapters.update(db, ch.id, '# Orig\n\nlater');
  const create = chapters.revisions(db, ch.id)[0]!;
  const noChapter = refusal(() => restoreRevision(db, OWNER, 9999, create.id));
  expect([noChapter.status, noChapter.message]).toEqual([404, 'Chapter not found']);
  // a revision of another chapter is not this chapter's
  const foreign = refusal(() => restoreRevision(db, OWNER, other.id, create.id));
  expect([foreign.status, foreign.message]).toEqual([404, 'Revision not found']);
  expect(refusal(() => restoreRevision(db, OWNER + 1, ch.id, create.id)).status).toBe(404);
  restoreRevision(db, OWNER, ch.id, create.id);
  expect(chapters.get(db, ch.id)!.body).toBe('# Orig\n\noriginal');
});

// ---------- moveTo (drag-reorder) ----------

test('moveTo moves chapter 1 to position 3 of 4', () => {
  const { db, sid } = setup();
  const [a] = ['# A', '# B', '# C', '# D'].map((t) => chapters.add(db, sid, t, 'imported'));
  chapters.moveTo(db, a!.id, 3);
  expect(titles(db, sid)).toEqual(['B', 'C', 'A', 'D']);
  expect(positions(db, sid)).toEqual([1, 2, 3, 4]);
});

test('moveTo moves the last chapter to the front', () => {
  const { db, sid } = setup();
  const list = ['# A', '# B', '# C', '# D'].map((t) => chapters.add(db, sid, t, 'imported'));
  chapters.moveTo(db, list[3]!.id, 1);
  expect(titles(db, sid)).toEqual(['D', 'A', 'B', 'C']);
  expect(positions(db, sid)).toEqual([1, 2, 3, 4]);
});

test('moveTo clamps an out-of-range position', () => {
  const { db, sid } = setup();
  const [a, b] = ['# A', '# B', '# C'].map((t) => chapters.add(db, sid, t, 'imported'));
  chapters.moveTo(db, a!.id, 99);
  expect(titles(db, sid)).toEqual(['B', 'C', 'A']);
  chapters.moveTo(db, a!.id, 0);
  expect(titles(db, sid)).toEqual(['A', 'B', 'C']);
  chapters.moveTo(db, b!.id, -5);
  expect(titles(db, sid)).toEqual(['B', 'A', 'C']);
  expect(positions(db, sid)).toEqual([1, 2, 3]);
});

test('moveTo leaves deleted chapters out of the numbering and renumbers headingless titles', () => {
  const { db, sid } = setup();
  const [a, gone, , d] = ['# A', '# Gone', 'plain', '# D'].map((t) => chapters.add(db, sid, t, 'imported'));
  chapters.remove(db, gone!.id);
  expect(titles(db, sid)).toEqual(['A', 'Chapter 2', 'D']);
  chapters.moveTo(db, d!.id, 1);
  expect(titles(db, sid)).toEqual(['D', 'A', 'Chapter 3']);
  expect(positions(db, sid)).toEqual([1, 2, 3]);
  // the deleted chapter keeps its old position and stays deleted
  expect(chapters.get(db, gone!.id)!.deleted_at).not.toBeNull();
  // moving a deleted chapter or a missing one does nothing
  chapters.moveTo(db, gone!.id, 1);
  chapters.moveTo(db, 9999, 1);
  expect(chapters.list(db, sid).map((c) => c.id)).toEqual([d!.id, a!.id, chapters.list(db, sid)[2]!.id]);
});

test('moveTo keeps positions 1..n unique for every move', () => {
  const { db, sid } = setup();
  const list = ['# A', '# B', '# C', '# D', '# E'].map((t) => chapters.add(db, sid, t, 'imported'));
  const other = stories.create(db, OWNER, { title: 'U', newCharacters: ['M'] });
  const foreign = chapters.add(db, other, '# X', 'imported');
  for (const ch of list) {
    for (let p = 1; p <= list.length; p++) {
      chapters.moveTo(db, ch.id, p);
      const order = chapters.list(db, sid);
      expect(order.map((c) => c.position)).toEqual([1, 2, 3, 4, 5]);
      expect(order.findIndex((c) => c.id === ch.id)).toBe(p - 1);
      expect(new Set(order.map((c) => c.id)).size).toBe(5);
    }
  }
  // other stories are untouched
  expect(chapters.list(db, other).map((c) => [c.id, c.position])).toEqual([[foreign.id, 1]]);
});
