import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import * as actions from '../src/lib/server/plan/actions';
import { outline } from '../src/lib/server/plan/outline';
import { addBeat, addBeatToGuide, addChapterToGuide, askRuns, removeBeat, removeBeatFromGuide } from '../src/lib/server/plan/runs';
import { chapters } from '../src/lib/server/storyline/repo';
import { stories } from '../src/lib/server/stories/repo';
import { acceptDraft } from '../src/lib/server/workbench/drafts';
import { threads } from '../src/lib/server/workbench/threads';
import { testDb } from './helpers/db';

const CHAPTERS = [
  { title: 'Shown it', beats: ['he lifts the cloth', 'it hums'] },
  { title: 'It answers', beats: ['she speaks to it'] },
];

/** A story with two written chapters, planned cards "One" and "Two", one stored direction and its active thread. */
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
  const thread = threads.active(db, storyId)!;
  return { db, storyId, one, two, directionId, runId, threadId: thread.id };
}

const used = (db: Database, id: number) => (db.query('SELECT used_json FROM plan_directions WHERE id = ?').get(id) as { used_json: string }).used_json;
const guideOf = (db: Database, threadId: number) => threads.get(db, threadId)!.guide;
const setGuide = (db: Database, threadId: number, guide: string) => db.query('UPDATE threads SET guide = ? WHERE id = ?').run(guide, threadId);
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

test('a beat goes to the guide as a new last line and is marked with the thread', () => {
  const { db, storyId, directionId, threadId } = setup();
  setGuide(db, threadId, 'The device\n- first');
  const r = addBeatToGuide(db, directionId, 0, 0, threadId);
  expect(r.guide).toBe('The device\n- first\n- he lifts the cloth');
  expect(guideOf(db, threadId)).toBe(r.guide);
  expect(used(db, directionId)).toBe(JSON.stringify([{ c: 0, b: 0, thread: threadId }]));
  expect(view(db, storyId).chapters[0]!.beats[0]).toEqual({ text: 'he lifts the cloth', used: true, added: false, guideThread: threadId });
});

test('the posted guide wins over the saved one', () => {
  const { db, directionId, threadId } = setup();
  setGuide(db, threadId, 'old');
  expect(addBeatToGuide(db, directionId, 0, 0, threadId, 'typed').guide).toBe('typed\nhe lifts the cloth');
  expect(guideOf(db, threadId)).toBe('typed\nhe lifts the cloth');
});

test('a second add of the same beat is refused 409', () => {
  const { db, directionId, threadId, one } = setup();
  addBeatToGuide(db, directionId, 0, 0, threadId);
  const e = refusal(() => addBeatToGuide(db, directionId, 0, 0, threadId));
  expect(e.status).toBe(409);
  expect(e.message).toBe('That beat is already in a guide.');
  const f = refusal(() => addBeat(db, directionId, 0, 0, one.id));
  expect(f.status).toBe(409);
  expect(f.message).toBe('That beat is already in a guide.');
  expect((db.query('SELECT beats FROM plan_chapters WHERE id = ?').get(one.id) as { beats: string }).beats).toBe('- the lamp gutters');
});

test('a beat already in the plan is refused for the guide with the plan sentence', () => {
  const { db, directionId, threadId, one } = setup();
  addBeat(db, directionId, 0, 0, one.id);
  const e = refusal(() => addBeatToGuide(db, directionId, 0, 0, threadId));
  expect(e.status).toBe(409);
  expect(e.message).toBe('That beat is already in the plan. Remove it first to add it somewhere else.');
  expect(guideOf(db, threadId)).toBe('');
});

test('a whole chapter: title first on an empty guide, then the unused beats', () => {
  const { db, directionId, threadId, one } = setup();
  addBeat(db, directionId, 0, 0, one.id);
  const r = addChapterToGuide(db, directionId, 0, threadId);
  expect(r).toEqual({ guide: 'Shown it\nit hums', added: 1 });
  expect(guideOf(db, threadId)).toBe('Shown it\nit hums');
  const marks = JSON.parse(used(db, directionId)) as { c: number; b: number | null; thread?: number }[];
  expect(marks).toContainEqual({ c: 0, b: 1, thread: threadId });
  expect(marks.some((m) => m.b === null)).toBe(false);
});

test('a chapter on a guide with text adds only its beats', () => {
  const { db, directionId, threadId } = setup();
  setGuide(db, threadId, '- a');
  expect(addChapterToGuide(db, directionId, 0, threadId)).toEqual({ guide: '- a\n- he lifts the cloth\n- it hums', added: 2 });
});

test('a chapter with every beat used is refused 409', () => {
  const { db, directionId, threadId } = setup();
  addChapterToGuide(db, directionId, 1, threadId);
  const e = refusal(() => addChapterToGuide(db, directionId, 1, threadId));
  expect(e.status).toBe(409);
  expect(e.message).toBe('Every beat of that chapter is already used.');
});

test('remove takes the line out and clears the mark', () => {
  const { db, directionId, threadId } = setup();
  addBeatToGuide(db, directionId, 0, 0, threadId, 'The device');
  const r = removeBeatFromGuide(db, directionId, 0, 0, threadId);
  expect(r).toEqual({ guide: 'The device', removed: true });
  expect(guideOf(db, threadId)).toBe('The device');
  expect(used(db, directionId)).toBe('[]');
});

test('an edited line is left alone, the mark is cleared', () => {
  const { db, directionId, threadId } = setup();
  addBeatToGuide(db, directionId, 0, 0, threadId, 'The device');
  const r = removeBeatFromGuide(db, directionId, 0, 0, threadId, 'The device\nhe lifts the cloth slowly');
  expect(r).toEqual({ guide: 'The device\nhe lifts the cloth slowly', removed: false });
  expect(used(db, directionId)).toBe('[]');
});

test('Plan-page removeBeat refuses a guide mark and touches no card', () => {
  const { db, directionId, threadId, one } = setup();
  db.query('UPDATE plan_chapters SET beats = ? WHERE id = ?').run('- the lamp gutters\n- he lifts the cloth', one.id);
  addBeatToGuide(db, directionId, 0, 0, threadId);
  const e = refusal(() => removeBeat(db, directionId, 0, 0));
  expect(e.status).toBe(404);
  expect(e.message).toBe('That beat is no longer there.');
  expect((db.query('SELECT beats FROM plan_chapters WHERE id = ?').get(one.id) as { beats: string }).beats).toBe('- the lamp gutters\n- he lifts the cloth');
  expect(used(db, directionId)).toBe(JSON.stringify([{ c: 0, b: 0, thread: threadId }]));
});

test('a legacy mark with no card and no thread is still removed from the last planned card that holds it', () => {
  const { db, directionId, threadId, one, two } = setup();
  db.query('UPDATE plan_chapters SET beats = ? WHERE id = ?').run('- the lamp gutters\n- he lifts the cloth', one.id);
  db.query('UPDATE plan_chapters SET beats = ? WHERE id = ?').run('he lifts the cloth', two.id);
  db.query('UPDATE plan_directions SET used_json = ? WHERE id = ?').run('[{"c":0,"b":0}]', directionId);
  expect(removeBeat(db, directionId, 0, 0).removed).toBe(true);
  expect((db.query('SELECT beats FROM plan_chapters WHERE id = ?').get(two.id) as { beats: string }).beats).toBe('');
  expect((db.query('SELECT beats FROM plan_chapters WHERE id = ?').get(one.id) as { beats: string }).beats).toBe('- the lamp gutters\n- he lifts the cloth');
  expect(used(db, directionId)).toBe('[]');
  expect(guideOf(db, threadId)).toBe('');
});

test('after the thread is accepted, remove is refused 409 and the new guide is untouched', () => {
  const { db, storyId, directionId, threadId } = setup();
  addBeatToGuide(db, directionId, 0, 0, threadId);
  const draft = Number(db.query("INSERT INTO drafts (thread_id, version, generated_text, reasoning, guide_snapshot) VALUES (?, 1, 'Text.', '', '')").run(threadId).lastInsertRowid);
  const { newThreadId } = acceptDraft(db, draft);
  setGuide(db, newThreadId, 'fresh guide');
  const e = refusal(() => actions.guideRemoveBeat(db, LOCAL_OWNER_ID, storyId, directionId, 0, 0));
  expect(e.status).toBe(409);
  expect(e.message).toBe('That beat belongs to an earlier chapter.');
  expect(guideOf(db, newThreadId)).toBe('fresh guide');
  expect(used(db, directionId)).toBe(JSON.stringify([{ c: 0, b: 0, thread: threadId }]));
});

test('a rework thread is refused', () => {
  const { db, storyId, directionId, threadId } = setup();
  db.query("UPDATE threads SET kind = 'rework' WHERE id = ?").run(threadId);
  expect(refusal(() => addBeatToGuide(db, directionId, 0, 0, threadId)).status).toBe(409);
  expect(refusal(() => addChapterToGuide(db, directionId, 0, threadId)).status).toBe(409);
  expect(storyId).toBeGreaterThan(0);
});

test('the wrappers write into the story active thread', () => {
  const { db, storyId, directionId, threadId } = setup();
  expect(actions.guideAddBeat(db, LOCAL_OWNER_ID, storyId, directionId, 0, 0).guide).toBe('he lifts the cloth');
  expect(actions.guideAddChapter(db, LOCAL_OWNER_ID, storyId, directionId, 1, 'x').added).toBe(1);
  expect(actions.guideRemoveBeat(db, LOCAL_OWNER_ID, storyId, directionId, 0, 0, 'x\nhe lifts the cloth').removed).toBe(true);
  expect(guideOf(db, threadId)).toBe('x');
});

test('ideas() returns only next-kind runs', () => {
  const { db, storyId, directionId } = setup();
  const end = Number(db.query("INSERT INTO plan_runs (story_id, kind, count, outcome) VALUES (?, 'ending', 2, 'ok')").run(storyId).lastInsertRowid);
  db.query("INSERT INTO plan_directions (story_id, run_id, kind, lean, count, seq, title, pitch, chapters_json) VALUES (?, ?, 'ending', '', 2, 0, 'End', 'P', ?)").run(storyId, end, JSON.stringify(CHAPTERS));
  const s = actions.ideas(db, {}, LOCAL_OWNER_ID, storyId)!;
  expect(s.runs.map((r) => r.kind)).toEqual(['next']);
  expect(s.runs[0]!.directions[0]!.id).toBe(directionId);
  expect(s.ask.live).toBe(false);
});

test('another owner gets 404 / null', () => {
  const { db, storyId, directionId } = setup();
  expect(actions.ideas(db, {}, 999, storyId)).toBeNull();
  expect(refusal(() => actions.guideAddBeat(db, 999, storyId, directionId, 0, 0)).status).toBe(404);
  expect(refusal(() => actions.guideAddChapter(db, 999, storyId, directionId, 0)).status).toBe(404);
  expect(refusal(() => actions.guideRemoveBeat(db, 999, storyId, directionId, 0, 0)).status).toBe(404);
});

test('a direction of another story is 404', () => {
  const { db, directionId } = setup();
  const other = stories.create(db, LOCAL_OWNER_ID, { title: 'Other' });
  expect(refusal(() => actions.guideAddBeat(db, LOCAL_OWNER_ID, other, directionId, 0, 0)).status).toBe(404);
});
