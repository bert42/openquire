import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections } from '../src/lib/server/connections/repo';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { ACCEPTED_TEXT, BUSY_TEXT, EDITOR_BUSY_TEXT, UserError } from '../src/lib/server/errors';
import { checkMeter, findings, isOutdated, latestCheck, startCheck } from '../src/lib/server/review/checks';
import { editorSettings } from '../src/lib/server/models/settings';
import { steps } from '../src/lib/server/review/steps';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { drafts } from '../src/lib/server/workbench/drafts';
import { abortGeneration, getGeneration, isThreadBusy, markInterrupted, subscribe } from '../src/lib/server/workbench/generations';
import { chaptersBefore, threads } from '../src/lib/server/workbench/threads';
import { testDb } from './helpers/db';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';

setDefaultTimeout(20_000);

const ENV: Record<string, string | undefined> = {};
const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const TEXT = 'The keeper climbed the stairs with two lamps.\n\nAt the top, Mara counted three gulls on the rail.\n\nShe lit the lamp and the fog drew back.';
const chunk = (content: string) => ({ choices: [{ delta: { content } }] });
/** A streamed reply carrying the given text, with the given completion token count. */
const streamed = (text: string, completionTokens = 20): MockReply => ({
  stream: [chunk(text.slice(0, 10)), chunk(text.slice(10)), { choices: [], usage: { prompt_tokens: 100, completion_tokens: completionTokens } }, '[DONE]'],
});
const finding = (paragraph: number, quote: string, category: string, title: string, patch: string | null = null) => ({ paragraph, quote, category, title, explanation: `About ${title}.`, patch });
const findingsReply = (...list: object[]) => streamed(JSON.stringify({ findings: list }));

/**
 * A story with two chapters, a draft of chapter 3 holding TEXT and, unless configure is false, an editor that talks to
 * a mock provider answering with the queued replies in turn.
 */
function setup(opts: { replies?: MockReply[]; configure?: boolean; text?: string } = {}) {
  const queue = [...(opts.replies ?? [])];
  const m = startMockOpenAI({ chat: () => queue.shift() ?? streamed('{"findings":[]}') });
  stops.push(m.stop);
  const db = testDb();
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Lighthouse', newCharacters: ['Mara'] });
  chapters.add(db, storyId, 'Chapter one: the keeper has two lamps.', 'generated');
  chapters.add(db, storyId, 'Chapter two: the gulls arrive.', 'generated');
  const thread = threads.active(db, storyId);
  const draft = drafts.create(db, thread.id, 'g');
  db.query('UPDATE drafts SET generated_text = ? WHERE id = ?').run(opts.text ?? TEXT, draft.id);
  if (opts.configure !== false) {
    const cid = connections.save(db, { name: 'Mock', baseUrl: m.url });
    editorSettings.update(db, editorSettings.global(db).id, { connection_id: cid, model: 'editor-model' });
  }
  return { db, storyId, threadId: thread.id, draftId: draft.id, requests: m.requests };
}

/** Resolves once the generation has ended (its onEnd has run by then). */
function ended(db: Database, id: number): Promise<string> {
  return new Promise((resolve) => {
    const row = getGeneration(db, id)!;
    if (!['pending', 'streaming'].includes(row.status)) return resolve(row.status);
    subscribe(db, id, { onDelta() {}, onEnd: (s) => resolve(s) });
  });
}

/** Starts a check and waits for it to finish. */
async function check(db: Database, draftId: number) {
  const r = startCheck(db, ENV, draftId);
  await ended(db, r.generationId);
  return r;
}

/** The UserError a call throws, as status, message and link. */
function refusal(fn: () => unknown) {
  try {
    fn();
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return { status: e.status, message: e.message, link: e.extra?.link };
  }
  throw new Error('expected a refusal');
}

const summary = (db: Database, draftId: number) => findings.list(db, draftId).map((f) => [f.seq, f.quote, f.category, f.state]);

test('chaptersBefore: a next thread sees every chapter, a rework thread the ones before its chapter', () => {
  const { db, storyId, threadId } = setup();
  chapters.add(db, storyId, 'Chapter three.', 'generated');
  const next = chaptersBefore(db, threads.get(db, threadId)!);
  expect([next.chapters.map((c) => c.position), next.chapterNumber, next.isLatest]).toEqual([[1, 2, 3], 4, true]);
  const [c1, c2, c3] = chapters.list(db, storyId);
  const rework = (chapterId: number) => {
    const id = Number(db.query("INSERT INTO threads (story_id, kind, chapter_id) VALUES (?, 'rework', ?)").run(storyId, chapterId).lastInsertRowid);
    return chaptersBefore(db, threads.get(db, id)!);
  };
  const r1 = rework(c1!.id);
  expect([r1.chapters, r1.chapterNumber, r1.isLatest]).toEqual([[], 1, false]);
  const r2 = rework(c2!.id);
  expect([r2.chapters.map((c) => c.id), r2.chapterNumber, r2.isLatest]).toEqual([[c1!.id], 2, false]);
  const r3 = rework(c3!.id);
  expect([r3.chapters.map((c) => c.id), r3.chapterNumber, r3.isLatest]).toEqual([[c1!.id, c2!.id], 3, true]);
});

test('a done check stores the findings in reply order with outcome ok', async () => {
  const { db, draftId, requests } = setup({
    replies: [findingsReply(finding(2, 'three gulls', 'count', 'Gull count', 'two gulls'), finding(1, 'two lamps', 'physical_state', 'Lamps'))],
  });
  const { checkId, generationId } = await check(db, draftId);
  expect(getGeneration(db, generationId)).toMatchObject({ kind: 'check', target_id: checkId, status: 'done' });
  expect(latestCheck(db, draftId)).toMatchObject({ id: checkId, draft_id: draftId, step_id: steps.latest(db, draftId).id, outcome: 'ok' });
  const list = findings.list(db, draftId);
  expect(list.map((f) => [f.seq, f.paragraph, f.quote, f.category, f.title, f.patch, f.state, f.check_id])).toEqual([
    [1, 2, 'three gulls', 'count', 'Gull count', 'two gulls', 'open', checkId],
    [2, 1, 'two lamps', 'physical_state', 'Lamps', null, 'open', checkId],
  ]);
  expect(findings.get(db, list[0]!.id)).toEqual(list[0]!);
  const body = requests.find((r) => r.path === '/v1/chat/completions')!.body;
  expect([body.model, body.max_tokens, body.temperature]).toEqual(['editor-model', 8000, 0.2]);
  expect(body.messages.at(-1).content).toContain('# Chapter 3: the text to check\n[1] The keeper climbed');
});

test('a second check replaces open findings, keeps kept ones still in the text and skips one equal to a kept one', async () => {
  const { db, draftId } = setup({
    replies: [
      findingsReply(finding(2, 'three gulls', 'count', 'Gulls'), finding(1, 'two lamps', 'count', 'Lamps'), finding(3, 'the fog drew back', 'continuity', 'Fog')),
      findingsReply(finding(1, 'climbed the stairs', 'physical_state', 'Stairs'), finding(1, ' two  lamps', 'count', 'Lamps again'), finding(1, 'two lamps', 'voice', 'Same words, other category')),
    ],
  });
  await check(db, draftId);
  const [, lamps, fog] = findings.list(db, draftId);
  db.query("UPDATE findings SET state = 'kept' WHERE id IN (?, ?)").run(lamps!.id, fog!.id);
  steps.record(db, draftId, 'edit', TEXT.replace('She lit the lamp and the fog drew back.', 'She lit the lamp.'));
  const { checkId } = await check(db, draftId);
  expect(latestCheck(db, draftId)!.outcome).toBe('ok');
  expect(summary(db, draftId)).toEqual([
    [2, 'two lamps', 'count', 'kept'],
    [4, 'climbed the stairs', 'physical_state', 'open'],
    [5, 'two lamps', 'voice', 'open'],
  ]);
  expect(findings.list(db, draftId)[1]!.check_id).toBe(checkId);
});

test('an unreadable reply records unreadable and leaves the findings alone', async () => {
  const { db, draftId } = setup({ replies: [findingsReply(finding(2, 'three gulls', 'count', 'Gulls')), streamed('Everything reads well to me.')] });
  await check(db, draftId);
  const before = findings.list(db, draftId);
  await check(db, draftId);
  expect(latestCheck(db, draftId)!.outcome).toBe('unreadable');
  expect(findings.list(db, draftId)).toEqual(before);
});

test('an unreadable reply that used the whole output limit records cut', async () => {
  const { db, draftId } = setup({ replies: [streamed('{"findings":[{"paragraph":1,"quote":"two', 50)] });
  editorSettings.update(db, editorSettings.global(db).id, { max_tokens: 50 });
  await check(db, draftId);
  expect(latestCheck(db, draftId)!.outcome).toBe('cut');
  expect(findings.list(db, draftId)).toEqual([]);
});

test('an aborted check leaves outcome null and the findings alone', async () => {
  const { db, draftId } = setup({ replies: [{ stream: [chunk('{"fin'), { delayMs: 3000 }, '[DONE]'] }] });
  const { generationId } = startCheck(db, ENV, draftId);
  await Bun.sleep(50);
  abortGeneration(db, generationId);
  expect(await ended(db, generationId)).toBe('aborted');
  expect(latestCheck(db, draftId)!.outcome).toBeNull();
});

test('a busy thread refuses: the editor text while a check runs, the co-author text otherwise', async () => {
  const { db, threadId, draftId } = setup({ replies: [{ stream: [{ delayMs: 3000 }, '[DONE]'] }] });
  const { generationId } = startCheck(db, ENV, draftId);
  expect(refusal(() => startCheck(db, ENV, draftId))).toEqual({ status: 409, message: EDITOR_BUSY_TEXT, link: undefined });
  expect(EDITOR_BUSY_TEXT).toBe('The editor is still reading. Wait for it or press Stop.');
  abortGeneration(db, generationId);
  await ended(db, generationId);
  db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES ('draft', ?, ?, 'streaming', '{}')").run(threadId, draftId);
  expect(refusal(() => startCheck(db, ENV, draftId))).toEqual({ status: 409, message: BUSY_TEXT, link: undefined });
});

test('an accepted thread refuses', () => {
  const { db, threadId, draftId } = setup();
  db.query("UPDATE threads SET archived_at = datetime('now') WHERE id = ?").run(threadId);
  expect(refusal(() => startCheck(db, ENV, draftId))).toEqual({ status: 409, message: ACCEPTED_TEXT, link: undefined });
});

test('empty text refuses', () => {
  const { db, draftId } = setup({ text: '  \n\n ' });
  expect(refusal(() => startCheck(db, ENV, draftId))).toEqual({ status: 400, message: 'There is no text to check yet.', link: undefined });
  expect(latestCheck(db, draftId)).toBeNull();
});

test('an unconfigured editor refuses with a link to the editor settings; the meter still works', () => {
  const { db, draftId } = setup({ configure: false });
  expect(refusal(() => startCheck(db, ENV, draftId))).toEqual({
    status: 400,
    message: 'Set a connection and model for the editor first',
    link: { href: '/settings/editor', label: 'open the editor settings' },
  });
  const meter = checkMeter(db, ENV, draftId);
  expect(meter.limit).toBeNull();
  expect(meter.estimate).toBeGreaterThan(0);
});

test('a request over the context length refuses, naming both numbers', () => {
  const { db, draftId } = setup({ text: Array.from({ length: 120 }, (_, i) => `Paragraph ${i}: the keeper climbed the stairs with two lamps.`).join('\n\n') });
  editorSettings.update(db, editorSettings.global(db).id, { context_length: 1200 });
  const { estimate, limit } = checkMeter(db, ENV, draftId);
  expect(limit).toBe(1200);
  expect(estimate).toBeGreaterThan(1200);
  expect(refusal(() => startCheck(db, ENV, draftId))).toEqual({
    status: 400,
    message: `This check needs about ${estimate.toLocaleString('en')} tokens, but the editor model takes 1,200. Choose a model with a larger context in the editor settings.`,
    link: undefined,
  });
  expect(estimate.toLocaleString('en')).toContain(',');
});

test('a check left streaming by a crash does not block a new one after markInterrupted', async () => {
  const { db, threadId, draftId } = setup();
  const stepId = steps.latest(db, draftId).id;
  const old = Number(db.query('INSERT INTO checks (draft_id, step_id) VALUES (?, ?)').run(draftId, stepId).lastInsertRowid);
  db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES ('check', ?, ?, 'streaming', '{}')").run(threadId, old);
  markInterrupted(db);
  expect(isThreadBusy(db, threadId)).toBe(false);
  const { checkId, generationId } = startCheck(db, ENV, draftId);
  expect(checkId).not.toBe(old);
  expect(await ended(db, generationId)).toBe('done');
  expect(isThreadBusy(db, threadId)).toBe(false);
});

test('isOutdated: an open finding whose quote was in the checked text and is gone', () => {
  const CHECKED = TEXT.replace('three gulls', 'four gulls');
  expect(isOutdated(TEXT, { paragraph: 2, quote: 'three gulls', state: 'open' }, TEXT)).toBe(false);
  expect(isOutdated(TEXT, { paragraph: 2, quote: 'four gulls', state: 'open' }, CHECKED)).toBe(true);
  expect(isOutdated(TEXT, { paragraph: 2, quote: 'four gulls', state: 'kept' }, CHECKED)).toBe(false);
  expect(isOutdated(TEXT, { paragraph: 2, quote: 'four gulls', state: 'fixed' }, CHECKED)).toBe(false);
  // no check (carried over into a rework): it was located when it came, so gone means outdated
  expect(isOutdated(TEXT, { paragraph: 2, quote: 'four gulls', state: 'open' }, null)).toBe(true);
});

test('isOutdated: a quote that was never in the checked text is not outdated', () => {
  expect(isOutdated(TEXT, { paragraph: 2, quote: 'seven gulls', state: 'open' }, TEXT)).toBe(false);
});
