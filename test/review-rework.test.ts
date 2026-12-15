import { afterEach, expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections } from '../src/lib/server/connections/repo';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { writerSettings } from '../src/lib/server/models/settings';
import { ACCEPTED_TEXT, UserError } from '../src/lib/server/errors';
import { assertEditable, findings } from '../src/lib/server/review/checks';
import { discardRework, dropReworkOf, openRework, reworkChanged, reworkOf, saveRework } from '../src/lib/server/review/rework';
import { discardRewrite, useRewrite } from '../src/lib/server/review/rewrites';
import { steps } from '../src/lib/server/review/steps';
import { restoreRevision } from '../src/lib/server/services';
import { characters } from '../src/lib/server/characters/repo';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { DraftError, acceptDraft, currentText, drafts } from '../src/lib/server/workbench/drafts';
import type { ChatParams, Conn } from '../src/lib/server/llm/client';
import { getGeneration, isRunning, startGeneration } from '../src/lib/server/workbench/generations';
import { contextFor, threads } from '../src/lib/server/workbench/threads';
import { testDb } from './helpers/db';
import { startMockOpenAI } from './helpers/mock-openai';

const REWORK_SAVED = 'This rework was already saved; reload the page';
const ONE = 'Chapter one: the keeper has two lamps.';
const TWO = 'Chapter two: the gulls arrive.\n\nMara counted three gulls on the rail.';

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

/** A story with two chapters and a writer on a mock connection (nothing is sent unless a test starts a run). */
function setup() {
  const db = testDb();
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Lighthouse', newCharacters: ['Mara'] });
  const one = chapters.add(db, storyId, ONE, 'generated');
  const two = chapters.add(db, storyId, TWO, 'generated');
  const story = stories.byId(db, storyId)!;
  const cid = connections.save(db, { name: 'Mock', baseUrl: 'http://127.0.0.1:1/v1' });
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: cid, model: 'writer-model' });
  return { db, storyId, one: one.id, two: two.id };
}

/** The UserError a call throws. */
function refusal(fn: () => unknown): UserError {
  try {
    fn();
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return e;
  }
  throw new Error('expected a refusal');
}

/** Inserts a finding in the given state and returns its id. */
function addFinding(db: Database, draftId: number, quote: string, state: 'open' | 'kept' | 'fixed', title = 'T'): number {
  const seq = (db.query('SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM findings WHERE draft_id = ?').get(draftId) as { s: number }).s;
  return Number(
    db
      .query("INSERT INTO findings (draft_id, seq, paragraph, quote, category, title, explanation, state) VALUES (?, ?, 1, ?, 'count', ?, 'Because.', ?)")
      .run(draftId, seq, quote, title, state).lastInsertRowid,
  );
}

/** Accepts a next-chapter draft holding `text` with the given findings; returns the new chapter's id and the draft id. */
function acceptWith(db: Database, storyId: number, text: string, add: (draftId: number) => void) {
  const thread = threads.active(db, storyId);
  const draft = drafts.create(db, thread.id, 'g');
  db.query('UPDATE drafts SET generated_text = ? WHERE id = ?').run(text, draft.id);
  db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES ('draft', ?, ?, 'done', '{}')").run(thread.id, draft.id);
  add(draft.id);
  return { chapterId: acceptDraft(db, draft.id).chapterId, draftId: draft.id };
}

/** Resolves once the condition holds (checked every 10 ms). */
async function until(cond: () => boolean): Promise<void> {
  while (!cond()) await new Promise((r) => setTimeout(r, 10));
}

const revisionCount = (db: Database, chapterId: number) => chapters.revisions(db, chapterId).length;
const count = (db: Database, table: string, where = '1') => (db.query(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n;

test('open seeds the chapter text as one seeded step; a second open returns the same draft', () => {
  const { db, two } = setup();
  const { draftId } = openRework(db, two);
  const d = drafts.get(db, draftId)!;
  expect(d.version).toBe(1);
  expect(d.generated_text).toBe(TWO);
  expect(d.guide_snapshot).toBe('');
  const t = threads.get(db, d.thread_id)!;
  expect(t.kind).toBe('rework');
  expect(t.chapter_id).toBe(two);
  expect(t.selected_draft_id).toBe(draftId);
  expect(steps.list(db, draftId).map((s) => [s.kind, s.text])).toEqual([['seeded', TWO]]);
  expect(reworkOf(db, two)).toEqual({ threadId: t.id, draftId });
  expect(openRework(db, two)).toEqual({ draftId });
  expect(count(db, 'threads', "kind = 'rework'")).toBe(1);
  expect(reworkChanged(db, draftId)).toBe(false);
});

test('open refuses a missing or trashed chapter', () => {
  const { db, one } = setup();
  expect(refusal(() => openRework(db, 9999))).toMatchObject({ status: 404, message: 'Chapter not found' });
  chapters.remove(db, one);
  expect(refusal(() => openRework(db, one))).toMatchObject({ status: 404, message: 'Chapter not found' });
});

test('two chapters can be reworked at once and the next thread stays the active one', () => {
  const { db, storyId, one, two } = setup();
  const next = threads.active(db, storyId);
  const a = openRework(db, one);
  const b = openRework(db, two);
  expect(a.draftId).not.toBe(b.draftId);
  expect(threads.active(db, storyId).id).toBe(next.id);
  expect(reworkOf(db, one)?.draftId).toBe(a.draftId);
  expect(reworkOf(db, two)?.draftId).toBe(b.draftId);
});

test('kept findings carry over from the accepted draft, skipping one whose quote is not in the chapter', () => {
  const { db, storyId } = setup();
  const text = 'The fog came in.\n\nThe lamp burned all night.';
  const { chapterId } = acceptWith(db, storyId, text, (id) => {
    addFinding(db, id, 'The lamp burned', 'kept', 'Lamp');
    addFinding(db, id, 'fog came', 'open', 'Open one');
    addFinding(db, id, 'came in', 'fixed', 'Fixed one');
    addFinding(db, id, 'a quote that is gone', 'kept', 'Gone');
  });
  const { draftId } = openRework(db, chapterId);
  const copied = findings.list(db, draftId);
  expect(copied.map((f) => [f.title, f.state, f.check_id, f.quote])).toEqual([['Lamp', 'kept', null, 'The lamp burned']]);
  expect(copied[0]!.paragraph).toBe(2);
});

test('kept findings carry over from an earlier saved rework rather than the accepted draft', () => {
  const { db, storyId } = setup();
  const text = 'The fog came in.\n\nThe lamp burned all night.';
  const { chapterId } = acceptWith(db, storyId, text, (id) => void addFinding(db, id, 'The lamp burned', 'kept', 'From accept'));
  const first = openRework(db, chapterId);
  db.query("DELETE FROM findings WHERE draft_id = ?").run(first.draftId);
  addFinding(db, first.draftId, 'fog came', 'kept', 'From rework');
  saveRework(db, first.draftId, { overwrite: false });
  const second = openRework(db, chapterId);
  expect(second.draftId).not.toBe(first.draftId);
  expect(findings.list(db, second.draftId).map((f) => [f.title, f.state, f.check_id])).toEqual([['From rework', 'kept', null]]);
});

test('save writes exactly one new edit revision even right after another edit, archives, and ends the rework', () => {
  const { db, two } = setup();
  chapters.update(db, two, TWO + '\n\nA hand edit.');
  const body = chapters.get(db, two)!.body;
  const { draftId } = openRework(db, two);
  const before = revisionCount(db, two);
  steps.record(db, draftId, 'edit', body + '\n\nReworked.');
  expect(saveRework(db, draftId, { overwrite: false })).toEqual({ chapterId: two });
  expect(chapters.get(db, two)!.body).toBe(body + '\n\nReworked.');
  const revs = chapters.revisions(db, two);
  expect(revs.length).toBe(before + 1);
  expect(revs.at(-1)!).toMatchObject({ kind: 'edit', body: body + '\n\nReworked.' });
  expect(revs.at(-2)!.body).toBe(body);
  const t = threads.get(db, drafts.get(db, draftId)!.thread_id)!;
  expect(t.archived_at).not.toBeNull();
  expect(reworkOf(db, two)).toBeNull();
});

test('save with the text unchanged archives and adds no revision', () => {
  const { db, two } = setup();
  const { draftId } = openRework(db, two);
  const before = revisionCount(db, two);
  saveRework(db, draftId, { overwrite: false });
  expect(revisionCount(db, two)).toBe(before);
  expect(chapters.get(db, two)!.body).toBe(TWO);
  expect(reworkOf(db, two)).toBeNull();
});

test('a chapter changed since the rework started is refused with code chapter-changed; overwrite saves', () => {
  const { db, two } = setup();
  chapters.update(db, two, 'Older text.', new Date(Date.now() - 3600_000));
  chapters.update(db, two, TWO, new Date(), false);
  const { draftId } = openRework(db, two);
  steps.record(db, draftId, 'edit', 'Reworked text.');
  const old = chapters.revisions(db, two).find((r) => r.body === 'Older text.')!;
  restoreRevision(db, LOCAL_OWNER_ID, two, old.id);
  expect(reworkChanged(db, draftId)).toBe(true);
  const e = refusal(() => saveRework(db, draftId, { overwrite: false }));
  expect(e).toMatchObject({ status: 409, message: 'The chapter was changed since this rework started.' });
  expect(e.extra?.code).toBe('chapter-changed');
  expect(chapters.get(db, two)!.body).toBe('Older text.');
  expect(reworkOf(db, two)).not.toBeNull();
  saveRework(db, draftId, { overwrite: true });
  expect(chapters.get(db, two)!.body).toBe('Reworked text.');
  expect(reworkOf(db, two)).toBeNull();
});

test('save refuses a next-chapter draft, a saved rework, and a draft with a pending rewrite', () => {
  const { db, storyId, two } = setup();
  const next = drafts.create(db, threads.active(db, storyId).id, 'g');
  expect(refusal(() => saveRework(db, next.id, { overwrite: false }))).toMatchObject({ status: 409, message: 'This draft is not a rework.' });
  const { draftId } = openRework(db, two);
  db.query("INSERT INTO rewrites (draft_id, step_id, from_par, to_par, original, instruction, text) VALUES (?, ?, 1, 1, 'x', '', 'y')").run(draftId, steps.latest(db, draftId).id);
  expect(refusal(() => saveRework(db, draftId, { overwrite: false })).message).toBe('Decide on the rewrite first: use it, try again or discard it.');
  db.query("UPDATE rewrites SET state = 'discarded' WHERE draft_id = ?").run(draftId);
  saveRework(db, draftId, { overwrite: false });
  expect(refusal(() => saveRework(db, draftId, { overwrite: false }))).toMatchObject({ status: 409, message: REWORK_SAVED });
  expect(refusal(() => saveRework(db, 9999, { overwrite: false })).status).toBe(404);
});

test('discard deletes the thread and its rows and leaves the chapter untouched', () => {
  const { db, two } = setup();
  const { draftId } = openRework(db, two);
  const threadId = drafts.get(db, draftId)!.thread_id;
  steps.record(db, draftId, 'edit', 'Changed.');
  addFinding(db, draftId, 'Changed', 'open');
  db.query("INSERT INTO rewrites (draft_id, step_id, from_par, to_par, original, instruction) VALUES (?, 1, 1, 1, 'x', '')").run(draftId);
  db.query("INSERT INTO checks (draft_id, step_id) VALUES (?, 1)").run(draftId);
  const revs = revisionCount(db, two);
  expect(discardRework(db, draftId)).toEqual({ chapterId: two });
  expect(threads.get(db, threadId)).toBeNull();
  for (const table of ['draft_steps', 'findings', 'rewrites', 'checks']) expect(count(db, table, `draft_id = ${draftId}`)).toBe(0);
  expect(count(db, 'drafts', `id = ${draftId}`)).toBe(0);
  expect(chapters.get(db, two)!.body).toBe(TWO);
  expect(revisionCount(db, two)).toBe(revs);
  expect(reworkOf(db, two)).toBeNull();
});

test('discard stops a live generation of the rework first', async () => {
  const m = startMockOpenAI({ chat: () => ({ stream: [{ delayMs: 5000 }, '[DONE]'] }) });
  stops.push(m.stop);
  const { db, two } = setup();
  const { draftId } = openRework(db, two);
  const threadId = drafts.get(db, draftId)!.thread_id;
  const checkId = Number(db.query('INSERT INTO checks (draft_id, step_id) VALUES (?, 1)').run(draftId).lastInsertRowid);
  const conn: Conn = { name: 'Mock', baseUrl: m.url, apiKey: null, timeoutMs: 10_000, extraHeaders: {} };
  const params: ChatParams = { model: 'm', messages: [{ role: 'user', content: 'x' }], temperature: 0, maxTokens: 10, reasoningEffort: 'off' };
  const genId = startGeneration(db, { scope: { threadId }, target: { kind: 'check', checkId }, conn, params });
  await until(() => m.requests.length > 0);
  discardRework(db, draftId);
  expect(threads.get(db, threadId)).toBeNull();
  expect(getGeneration(db, genId)).toBeNull();
  await until(() => !isRunning(db, genId));
});

test('dropReworkOf deletes the open rework of a chapter and does nothing without one', () => {
  const { db, one, two } = setup();
  const { draftId } = openRework(db, two);
  dropReworkOf(db, one);
  expect(reworkOf(db, two)?.draftId).toBe(draftId);
  dropReworkOf(db, two);
  expect(reworkOf(db, two)).toBeNull();
  expect(count(db, 'drafts', `id = ${draftId}`)).toBe(0);
});

test('acceptDraft refuses a rework draft', () => {
  const { db, storyId, two } = setup();
  const { draftId } = openRework(db, two);
  expect(() => acceptDraft(db, draftId)).toThrow(new DraftError('This is a rework; save it to its chapter instead.'));
  expect(chapters.list(db, storyId).length).toBe(2);
  expect(reworkOf(db, two)?.draftId).toBe(draftId);
});

test('a brainstorm request of the story is the same with a rework open', () => {
  const { db, storyId, two } = setup();
  const action = { kind: 'brainstorm' as const, question: 'What next?' };
  const before = contextFor(db, storyId, action, {}).messages;
  const { draftId } = openRework(db, two);
  steps.record(db, draftId, 'edit', 'Reworked text.');
  expect(contextFor(db, storyId, action, {}).messages).toEqual(before);
});

/** Inserts a finished pending rewrite of paragraph 1 read from the given step; returns its id. */
function insertRewrite(db: Database, draftId: number, stepId: number): number {
  return Number(
    db.query("INSERT INTO rewrites (draft_id, step_id, from_par, to_par, original, instruction, text) VALUES (?, ?, 1, 1, 'x', '', 'New first paragraph.')").run(draftId, stepId).lastInsertRowid,
  );
}

const rewriteState = (db: Database, id: number) => (db.query('SELECT state FROM rewrites WHERE id = ?').get(id) as { state: string }).state;

test('useRewrite on an accepted next-chapter draft is refused before anything changes; discardRewrite still works', () => {
  const { db, storyId } = setup();
  const thread = threads.active(db, storyId);
  const next = drafts.create(db, thread.id, 'g');
  db.query("UPDATE drafts SET generated_text = 'Next text.' WHERE id = ?").run(next.id);
  const id = insertRewrite(db, next.id, steps.latest(db, next.id).id);
  db.query("UPDATE threads SET archived_at = datetime('now') WHERE id = ?").run(thread.id);
  expect(refusal(() => useRewrite(db, id))).toMatchObject({ status: 409, message: ACCEPTED_TEXT });
  expect(rewriteState(db, id)).toBe('pending');
  expect(currentText(drafts.get(db, next.id)!)).toBe('Next text.');
  expect(steps.list(db, next.id).length).toBe(1);
  discardRewrite(db, id);
  expect(rewriteState(db, id)).toBe('discarded');
});

test('assertEditable and useRewrite name a saved rework; discardRewrite still works', () => {
  const { db, two } = setup();
  const { draftId } = openRework(db, two);
  const id = insertRewrite(db, draftId, steps.latest(db, draftId).id);
  db.query("UPDATE threads SET archived_at = datetime('now') WHERE id = ?").run(drafts.get(db, draftId)!.thread_id);
  expect(refusal(() => assertEditable(db, draftId))).toMatchObject({ status: 409, message: REWORK_SAVED });
  expect(refusal(() => useRewrite(db, id))).toMatchObject({ status: 409, message: REWORK_SAVED });
  expect(rewriteState(db, id)).toBe('pending');
  expect(currentText(drafts.get(db, draftId)!)).toBe(TWO);
  expect(steps.list(db, draftId).length).toBe(1);
  discardRewrite(db, id);
  expect(rewriteState(db, id)).toBe('discarded');
});
