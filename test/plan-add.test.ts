import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import * as actions from '../src/lib/server/plan/actions';
import { outline } from '../src/lib/server/plan/outline';
import { addBeat, addDirectionChapter, appendBeat, askRuns, dropBeat, removeBeat, removeDirectionChapter } from '../src/lib/server/plan/runs';
import { chapters } from '../src/lib/server/storyline/repo';
import { stories } from '../src/lib/server/stories/repo';
import { testDb } from './helpers/db';

const CHAPTERS = [
  { title: 'Shown it', beats: ['he lifts the cloth', 'it hums'] },
  { title: 'It answers', beats: ['she speaks to it'] },
];

/** A story with two written chapters, planned cards "One" and "Two", and one stored direction. */
function setup() {
  const db = testDb();
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Lighthouse' });
  for (const body of ['Chapter one.', 'Chapter two.']) chapters.add(db, storyId, body, 'generated');
  const one = outline.add(db, storyId, { title: 'One', beats: '- the lamp gutters' });
  const two = outline.add(db, storyId, { title: 'Two', beats: '' });
  const runId = Number(db.query("INSERT INTO plan_runs (story_id, kind, count, outcome) VALUES (?, 'next', 2, 'ok')").run(storyId).lastInsertRowid);
  const directionId = Number(
    db.query("INSERT INTO plan_directions (story_id, run_id, kind, lean, count, seq, title, pitch, chapters_json) VALUES (?, ?, 'next', '', 2, 0, 'The device', 'P', ?)").run(storyId, runId, JSON.stringify(CHAPTERS)).lastInsertRowid,
  );
  return { db, storyId, one, two, directionId };
}

const used = (db: Database, id: number) => (db.query('SELECT used_json FROM plan_directions WHERE id = ?').get(id) as { used_json: string }).used_json;
const cardCount = (db: Database, storyId: number) => (db.query('SELECT COUNT(*) AS n FROM plan_chapters WHERE story_id = ?').get(storyId) as { n: number }).n;
const view = (db: Database, storyId: number) => askRuns(db, storyId)[0]!.directions[0]!;

function refusal(fn: () => unknown): UserError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(UserError);
    return e as UserError;
  }
  throw new Error('expected a refusal');
}

test('appendBeat follows the append rule', () => {
  expect(appendBeat('', 'x')).toBe('x');
  expect(appendBeat('  \n ', 'x')).toBe('x');
  expect(appendBeat('a\n\n', 'x')).toBe('a\nx');
  expect(appendBeat('- a\n- b', 'x')).toBe('- a\n- b\n- x');
  expect(appendBeat('• a', 'x')).toBe('• a\n• x');
  expect(appendBeat('- a\n\n  ', 'x')).toBe('- a\n- x');
});

test('a beat added to a planned card is appended and read as used, the others not', () => {
  const { db, storyId, one, directionId } = setup();
  addBeat(db, directionId, 0, 1, one.id);
  expect((db.query('SELECT beats FROM plan_chapters WHERE id = ?').get(one.id) as { beats: string }).beats).toBe('- the lamp gutters\n- it hums');
  const v = view(db, storyId);
  expect(v.chapters[0]!.used).toBe(false);
  expect(v.chapters[0]!.beats.map((b) => b.used)).toEqual([false, true]);
  expect(v.chapters[1]!.beats.map((b) => b.used)).toEqual([false]);
  expect(used(db, directionId)).toBe(JSON.stringify([{ c: 0, b: 1, card: one.id }]));
});

test("a beat added to 'new' makes a card at the end titled with the direction chapter", () => {
  const { db, storyId, directionId } = setup();
  const r = addBeat(db, directionId, 1, 0, 'new');
  const card = db.query('SELECT title, beats, position FROM plan_chapters WHERE id = ?').get(r.cardId) as { title: string; beats: string; position: number };
  expect(card).toEqual({ title: 'It answers', beats: 'she speaks to it', position: 3 });
  expect(outline.planned(db, storyId).at(-1)!.id).toBe(r.cardId);
  expect(r.number).toBe(5);
});

test('a beat already added is refused a second time and changes nothing', () => {
  const { db, directionId, two } = setup();
  addBeat(db, directionId, 0, 0, two.id);
  const e = refusal(() => addBeat(db, directionId, 0, 0, two.id));
  expect(e.status).toBe(409);
  expect((db.query('SELECT beats FROM plan_chapters WHERE id = ?').get(two.id) as { beats: string }).beats).toBe('he lifts the cloth');
  expect(used(db, directionId)).toBe(JSON.stringify([{ c: 0, b: 0, card: two.id }]));
});

test('dropBeat takes out the last line that reads as the beat, prefix or not', () => {
  expect(dropBeat('a\nx\nb\nx', 'x')).toBe('a\nx\nb');
  expect(dropBeat('- a\n-  x ', 'x')).toBe('- a');
  expect(dropBeat('a\nxy', 'x')).toBeNull();
  expect(dropBeat('', 'x')).toBeNull();
});

test('removing an added beat takes its line out of the card it went to and clears the mark', () => {
  const { db, storyId, directionId, one, two } = setup();
  addBeat(db, directionId, 0, 0, one.id);
  addBeat(db, directionId, 0, 1, two.id);
  expect(view(db, storyId).chapters[0]!.beats.map((b) => b.added)).toEqual([true, true]);
  expect(removeBeat(db, directionId, 0, 0)).toEqual({ removed: true, number: 3 });
  expect((db.query('SELECT beats FROM plan_chapters WHERE id = ?').get(one.id) as { beats: string }).beats).toBe('- the lamp gutters');
  expect((db.query('SELECT beats FROM plan_chapters WHERE id = ?').get(two.id) as { beats: string }).beats).toBe('it hums');
  expect(view(db, storyId).chapters[0]!.beats.map((b) => b.used)).toEqual([false, true]);
  addBeat(db, directionId, 0, 0, two.id); // it can be added again, somewhere else
  expect((db.query('SELECT beats FROM plan_chapters WHERE id = ?').get(two.id) as { beats: string }).beats).toBe('it hums\nhe lifts the cloth');
});

test('removing a beat whose line was edited removes nothing and clears the mark', () => {
  const { db, directionId, two } = setup();
  addBeat(db, directionId, 0, 0, two.id);
  outline.save(db, two.id, 'beats', 'he lifts the cloth, slowly');
  expect(removeBeat(db, directionId, 0, 0)).toEqual({ removed: false, number: null });
  expect((db.query('SELECT beats FROM plan_chapters WHERE id = ?').get(two.id) as { beats: string }).beats).toBe('he lifts the cloth, slowly');
  expect(used(db, directionId)).toBe('[]');
});

test("removing a beat that made a new card deletes the card while it holds nothing else", () => {
  const { db, storyId, directionId } = setup();
  const before = cardCount(db, storyId);
  addBeat(db, directionId, 1, 0, 'new');
  expect(removeBeat(db, directionId, 1, 0)).toEqual({ removed: true, number: null });
  expect(cardCount(db, storyId)).toBe(before);
  const r = addBeat(db, directionId, 1, 0, 'new');
  outline.save(db, r.cardId, 'beats', 'she speaks to it\nand it answers');
  expect(removeBeat(db, directionId, 1, 0).removed).toBe(true);
  expect(db.query('SELECT beats FROM plan_chapters WHERE id = ?').get(r.cardId)).toEqual({ beats: 'and it answers' });
});

test('a mark that names no card (made before cards were kept) finds the line in the planned cards', () => {
  const { db, directionId, one } = setup();
  outline.save(db, one.id, 'beats', '- the lamp gutters\n- it hums');
  db.query('UPDATE plan_directions SET used_json = ? WHERE id = ?').run('[{"c":0,"b":1}]', directionId);
  expect(removeBeat(db, directionId, 0, 1)).toEqual({ removed: true, number: 3 });
  expect((db.query('SELECT beats FROM plan_chapters WHERE id = ?').get(one.id) as { beats: string }).beats).toBe('- the lamp gutters');
});

test('removing a beat that is not marked as added is refused', () => {
  const { db, directionId } = setup();
  expect(refusal(() => removeBeat(db, directionId, 0, 0)).status).toBe(404);
  expect(refusal(() => removeBeat(db, directionId, 9, 0)).status).toBe(404);
});

test('removing an added chapter deletes its card while unchanged, and leaves an edited one', () => {
  const { db, storyId, directionId } = setup();
  const before = cardCount(db, storyId);
  addDirectionChapter(db, directionId, 0);
  expect(refusal(() => addDirectionChapter(db, directionId, 0)).status).toBe(409);
  expect(removeDirectionChapter(db, directionId, 0)).toEqual({ removed: true });
  expect(cardCount(db, storyId)).toBe(before);
  expect(used(db, directionId)).toBe('[]');
  const r = addDirectionChapter(db, directionId, 0);
  outline.save(db, r.cardId, 'beats', 'he lifts the cloth\nit hums\nmine');
  expect(removeDirectionChapter(db, directionId, 0)).toEqual({ removed: false });
  expect(cardCount(db, storyId)).toBe(before + 1);
  expect(used(db, directionId)).toBe('[]');
});

test("another owner's direction cannot be undone", () => {
  const { db, directionId, two } = setup();
  addBeat(db, directionId, 0, 0, two.id);
  expect(refusal(() => actions.removeBeat(db, LOCAL_OWNER_ID + 1, directionId, 0, 0)).status).toBe(404);
  expect(refusal(() => actions.removeDirectionChapter(db, LOCAL_OWNER_ID + 1, directionId, 0)).status).toBe(404);
});

test('a chapter added whole is a card with its beats one per line, and it and its beats read as used', () => {
  const { db, storyId, directionId } = setup();
  const r = addDirectionChapter(db, directionId, 0);
  expect(db.query('SELECT title, beats FROM plan_chapters WHERE id = ?').get(r.cardId)).toEqual({ title: 'Shown it', beats: 'he lifts the cloth\nit hums' });
  const v = view(db, storyId);
  expect(v.chapters[0]!.used).toBe(true);
  expect(v.chapters[0]!.beats.map((b) => b.used)).toEqual([true, true]);
  expect(v.chapters[1]!.used).toBe(false);
  expect(used(db, directionId)).toBe(JSON.stringify([{ c: 0, b: null, card: r.cardId, made: true }]));
});

test('bad indexes are refused and change nothing', () => {
  const { db, storyId, one, directionId } = setup();
  const before = cardCount(db, storyId);
  for (const [c, b] of [[2, 0], [0, 2], [-1, 0], [0, -1], [1.5, 0], [0, 1.5]] as const) {
    for (const target of [one.id, 'new'] as const) {
      const e = refusal(() => addBeat(db, directionId, c, b, target));
      expect([e.message, e.status]).toEqual(['That beat is no longer there.', 404]);
    }
  }
  for (const c of [2, -1, 0.5]) expect(refusal(() => addDirectionChapter(db, directionId, c)).message).toBe('That beat is no longer there.');
  expect(cardCount(db, storyId)).toBe(before);
  expect((db.query('SELECT beats FROM plan_chapters WHERE id = ?').get(one.id) as { beats: string }).beats).toBe('- the lamp gutters');
  expect(used(db, directionId)).toBe('[]');
});

test('a target that is written, deleted or another story\'s is refused and changes nothing', () => {
  const { db, storyId, one, two, directionId } = setup();
  const other = stories.create(db, LOCAL_OWNER_ID, { title: 'Other' });
  const foreign = outline.add(db, other, { title: 'Foreign', beats: 'f' });
  const live = chapters.list(db, storyId)[0]!;
  db.query('UPDATE plan_chapters SET chapter_id = ? WHERE id = ?').run(live.id, one.id);
  outline.remove(db, two.id);
  for (const target of [one.id, two.id, foreign.id]) {
    const e = refusal(() => addBeat(db, directionId, 0, 0, target));
    expect([e.message, e.status]).toEqual(['That chapter is already written. Choose another one.', 409]);
  }
  expect((db.query('SELECT beats FROM plan_chapters WHERE id = ?').get(foreign.id) as { beats: string }).beats).toBe('f');
  expect((db.query('SELECT beats FROM plan_chapters WHERE id = ?').get(one.id) as { beats: string }).beats).toBe('- the lamp gutters');
  expect(used(db, directionId)).toBe('[]');
});

test("another owner's direction is not found", () => {
  const { db, directionId, one } = setup();
  const e = refusal(() => actions.addBeat(db, LOCAL_OWNER_ID + 1, directionId, 0, 0, one.id));
  expect([e.message, e.status]).toEqual(['Direction not found', 404]);
  expect(refusal(() => actions.addDirectionChapter(db, LOCAL_OWNER_ID + 1, directionId, 0)).message).toBe('Direction not found');
  expect(used(db, directionId)).toBe('[]');
});

test("the action returns the card's number as the Plan page shows it", () => {
  const { db, two, directionId } = setup();
  expect(actions.addBeat(db, LOCAL_OWNER_ID, directionId, 0, 0, two.id)).toEqual({ cardId: two.id, number: 4 });
  expect(actions.addDirectionChapter(db, LOCAL_OWNER_ID, directionId, 1).number).toBe(5);
});

test('used_json that does not read counts as no marks, and adding still works', () => {
  const { db, storyId, one, directionId } = setup();
  db.query("UPDATE plan_directions SET used_json = 'nonsense' WHERE id = ?").run(directionId);
  const v = view(db, storyId);
  expect(v.chapters.flatMap((c) => [c.used, ...c.beats.map((b) => b.used)])).toEqual([false, false, false, false, false]);
  addBeat(db, directionId, 1, 0, one.id);
  expect(used(db, directionId)).toBe(JSON.stringify([{ c: 1, b: 0, card: one.id }]));
});
