import { expect, test } from 'bun:test';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { addChapter, moveChapter, removeChapter, saveChapter, state } from '../src/lib/server/plan/actions';
import { beatsOf, outline } from '../src/lib/server/plan/outline';
import { testDb } from './helpers/db';

/** A story and its first planned cards. */
function setup() {
  const db = testDb();
  const storyId = stories.create(db, 1, { title: 'Fog' });
  const one = outline.add(db, storyId, { title: 'One', beats: '- first\n- second' });
  const two = outline.add(db, storyId, { title: 'Two', beats: '• third' });
  return { db, storyId, one, two };
}

test('beatsOf trims lines, drops bullets and blank lines', () => {
  expect(beatsOf('  - one  \n\n• two\nthree\n  ')).toEqual(['one', 'two', 'three']);
  expect(beatsOf('')).toEqual([]);
});

test('add appends at the next position', () => {
  const { db, storyId, one, two } = setup();
  expect([one.position, two.position]).toEqual([1, 2]);
  expect(outline.add(db, storyId, { title: 'Three', beats: '' }).position).toBe(3);
  expect(outline.planned(db, storyId).map((c) => c.title)).toEqual(['One', 'Two', 'Three']);
});

test('move swaps only among planned cards and is a no-op at the ends', () => {
  const { db, storyId, one, two } = setup();
  outline.move(db, one.id, 'up');
  expect(outline.planned(db, storyId).map((c) => c.id)).toEqual([one.id, two.id]);
  outline.move(db, one.id, 'down');
  expect(outline.planned(db, storyId).map((c) => c.id)).toEqual([two.id, one.id]);
  outline.move(db, two.id, 'up');
  expect(outline.planned(db, storyId).map((c) => c.id)).toEqual([two.id, one.id]);
  outline.move(db, one.id, 'down');
  expect(outline.planned(db, storyId).map((c) => c.id)).toEqual([two.id, one.id]);
});

test('remove closes the gap in positions', () => {
  const { db, storyId, one, two } = setup();
  const three = outline.add(db, storyId, { title: 'Three', beats: '' });
  outline.remove(db, two.id);
  expect(outline.list(db, storyId).map((c) => [c.id, c.position])).toEqual([
    [one.id, 1],
    [three.id, 2],
  ]);
});

test('markWritten moves a card out of planned; trashing the chapter puts it back and restoring takes it out', () => {
  const { db, storyId, one, two } = setup();
  const chapter = chapters.add(db, storyId, 'Chapter text', 'generated');
  outline.markWritten(db, one.id, chapter.id);
  expect(outline.planned(db, storyId).map((c) => c.id)).toEqual([two.id]);
  chapters.remove(db, chapter.id);
  expect(outline.planned(db, storyId).map((c) => c.id)).toEqual([one.id, two.id]);
  chapters.restore(db, chapter.id);
  expect(outline.planned(db, storyId).map((c) => c.id)).toEqual([two.id]);
});

test('markWritten on a card that is already written changes nothing', () => {
  const { db, storyId, one } = setup();
  const chapter = chapters.add(db, storyId, 'One', 'generated');
  outline.markWritten(db, one.id, chapter.id);
  const before = outline.list(db, storyId).find((c) => c.id === one.id)!;
  outline.markWritten(db, one.id, chapter.id + 99);
  expect(outline.list(db, storyId).find((c) => c.id === one.id)).toEqual(before);
});

test('state numbers planned cards on from the written chapters and gives each written chapter its card', () => {
  const { db, storyId, one } = setup();
  const first = chapters.add(db, storyId, 'One', 'generated');
  const second = chapters.add(db, storyId, 'Two', 'generated');
  outline.markWritten(db, one.id, first.id);
  const s = state(db, {}, 1, storyId)!;
  expect(s.story).toEqual({ id: storyId, title: 'Fog', premise: '', planLean: '' });
  expect(s.written).toEqual([
    { number: 1, chapterId: first.id, title: first.title, planned: { title: 'One', beats: ['first', 'second'] } },
    { number: 2, chapterId: second.id, title: second.title, planned: null },
  ]);
  expect(s.planned).toEqual([{ id: 2, number: 3, title: 'Two', beats: '• third' }]);
});

test('every action refuses another owner with 404', () => {
  const { db, storyId, one } = setup();
  expect(() => addChapter(db, 2, storyId)).toThrow(/Story not found/);
  expect(() => saveChapter(db, 2, one.id, 'title', 'X')).toThrow(/Planned chapter not found/);
  expect(() => moveChapter(db, 2, one.id, 'up')).toThrow(/Planned chapter not found/);
  expect(() => removeChapter(db, 2, one.id)).toThrow(/Planned chapter not found/);
  expect(state(db, {}, 2, storyId)).toBe(null);
});
