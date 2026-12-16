import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections } from '../src/lib/server/connections/repo';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { writerSettings } from '../src/lib/server/models/settings';
import { cast } from '../src/lib/server/cast/repo';
import type { ChatMessage } from '../src/lib/server/llm/client';
import { BUSY_TEXT, REWRITE_PENDING_TEXT, UserError } from '../src/lib/server/errors';
import { applyPatch, findings, startCheck } from '../src/lib/server/review/checks';
import { markRun } from '../src/lib/server/review/paragraphs';
import { discardRewrite, pendingRewrite, startRewrite, useRewrite } from '../src/lib/server/review/rewrites';
import { steps } from '../src/lib/server/review/steps';
import { characters } from '../src/lib/server/characters/repo';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { accept, revertDraft, saveDraftEdit } from '../src/lib/server/workbench/actions';
import { REWRITE_TEMPLATE } from '../src/lib/server/workbench/context';
import { currentText, drafts } from '../src/lib/server/workbench/drafts';
import { getGeneration, markInterrupted, subscribe } from '../src/lib/server/workbench/generations';
import { rewriteContextFor, threads } from '../src/lib/server/workbench/threads';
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
const streamed = (text: string): MockReply => ({ stream: [chunk(text.slice(0, 5)), chunk(text.slice(5)), { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } }, '[DONE]'] });

/** A story with two chapters, a draft of chapter 3 holding TEXT, and the character's writer on a mock provider answering with the queued replies. */
function setup(opts: { replies?: MockReply[]; text?: string } = {}) {
  const queue = [...(opts.replies ?? [])];
  const m = startMockOpenAI({ chat: () => queue.shift() ?? streamed('Rewritten.') });
  stops.push(m.stop);
  const db = testDb();
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Lighthouse', newCharacters: ['Mara'] });
  db.query("UPDATE stories SET notes = 'Fog season.', user_name = 'Sam' WHERE id = ?").run(storyId);
  chapters.add(db, storyId, 'Chapter one: the keeper has two lamps.', 'generated');
  chapters.add(db, storyId, 'Chapter two: the gulls arrive.', 'generated');
  const mara = cast.list(db, storyId)[0]!.characterId;
  const cid = connections.save(db, { name: 'Mock', baseUrl: m.url });
  characters.update(db, mara, { personality: 'Keeper of the light.' });
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: cid, model: 'writer-model', prompt: 'You write as {{char}} for {{user}}.' });
  const thread = threads.active(db, storyId);
  const draft = drafts.create(db, thread.id, 'g');
  db.query('UPDATE drafts SET generated_text = ? WHERE id = ?').run(opts.text ?? TEXT, draft.id);
  db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES ('draft', ?, ?, 'done', '{}')").run(thread.id, draft.id);
  return { db, storyId, threadId: thread.id, draftId: draft.id, requests: m.requests };
}

/** Resolves once the generation has ended. */
function ended(db: Database, id: number): Promise<string> {
  return new Promise((resolve) => {
    const row = getGeneration(db, id)!;
    if (!['pending', 'streaming'].includes(row.status)) return resolve(row.status);
    subscribe(db, id, { onDelta() {}, onEnd: (s) => resolve(s) });
  });
}

/** Starts a rewrite and waits for the writer to finish. */
async function rewrite(db: Database, draftId: number, input: Parameters<typeof startRewrite>[3]) {
  const r = startRewrite(db, ENV, draftId, input);
  await ended(db, r.generationId);
  return r;
}

/** The UserError a call throws, as status and message. */
function refusal(fn: () => unknown) {
  try {
    fn();
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return { status: e.status as number, message: e.message };
  }
  throw new Error('expected a refusal');
}

/** Inserts an open finding and returns its id. */
function addFinding(db: Database, draftId: number, paragraph: number, quote: string): number {
  return Number(
    db
      .query("INSERT INTO findings (draft_id, seq, paragraph, quote, category, title, explanation, patch) VALUES (?, 1, ?, ?, 'count', 'Gulls', 'Because.', 'two gulls')")
      .run(draftId, paragraph, quote).lastInsertRowid,
  );
}

const text = (db: Database, draftId: number) => currentText(drafts.get(db, draftId)!);
const filled = (n: number, marked: string, instruction: string) =>
  'Below is the current text of Chapter ' + n + '. The part between the lines <<<REWRITE and REWRITE>>> is to be rewritten; everything else stays exactly as it is.\n\n' +
  marked +
  '\n\nWhat to change: ' +
  instruction +
  '\n\nReply with only the new text for the marked part: no markers, no heading, no comments. Keep the voice and tense of the chapter and make it join cleanly with what comes before and after.';

test('REWRITE_TEMPLATE is the fixed text', () => {
  expect(REWRITE_TEMPLATE).toBe(filled(Number.NaN, '{marked}', '{instruction}').replace('NaN', '{n}'));
});

test('the rewrite request of a next-chapter draft: system, every chapter, then the filled template', async () => {
  const { db, threadId, draftId, requests } = setup();
  const marked = markRun(TEXT, 2, 2);
  const expected: ChatMessage[] = [
    { role: 'system', content: 'You write as Mara for Sam.\n\nStory title: The Lighthouse\n\n## Cast\n\n### Mara\nKeeper of the light.\n\n## Story notes\nFog season.' },
    { role: 'assistant', content: 'Chapter one: the keeper has two lamps.' },
    { role: 'assistant', content: 'Chapter two: the gulls arrive.' },
    { role: 'user', content: filled(3, marked, 'Make it two gulls.') },
  ];
  const ctx = rewriteContextFor(db, threads.get(db, threadId)!, marked, 'Make it two gulls.', ENV);
  expect(ctx.messages).toEqual(expected);
  expect(ctx.request.params.model).toBe('writer-model');
  await rewrite(db, draftId, { from: 2, to: 2, instruction: 'Make it two gulls.' });
  const body = requests.find((r) => r.path === '/v1/chat/completions')!.body;
  expect(body.model).toBe('writer-model');
  expect(body.messages).toEqual(expected);
});

test('a blank instruction is sent as the default one', () => {
  const { db, threadId } = setup();
  const ctx = rewriteContextFor(db, threads.get(db, threadId)!, 'M', '  \n', ENV);
  expect(ctx.messages.at(-1)!.content).toBe(filled(3, 'M', 'Rewrite this part so it reads better, changing no facts.'));
});

test('the rewrite request of a rework of chapter 2 of 3 sends only chapter 1', () => {
  const { db, storyId } = setup();
  chapters.add(db, storyId, 'Chapter three: the fog.', 'generated');
  const c2 = chapters.list(db, storyId)[1]!;
  const id = Number(db.query("INSERT INTO threads (story_id, kind, chapter_id) VALUES (?, 'rework', ?)").run(storyId, c2.id).lastInsertRowid);
  const ctx = rewriteContextFor(db, threads.get(db, id)!, 'MARKED', 'Shorter.', ENV);
  expect(ctx.messages).toEqual([
    { role: 'system', content: 'You write as Mara for Sam.\n\nStory title: The Lighthouse\n\n## Cast\n\n### Mara\nKeeper of the light.\n\n## Story notes\nFog season.' },
    { role: 'assistant', content: 'Chapter one: the keeper has two lamps.' },
    { role: 'user', content: filled(2, 'MARKED', 'Shorter.') },
  ]);
});

test('starting stores the original and the step, and locks the text until decided', async () => {
  const { db, draftId } = setup();
  const findingId = addFinding(db, draftId, 2, 'three gulls');
  const { rewriteId, generationId } = await rewrite(db, draftId, { from: 2, to: 3, instruction: ' Calmer. ' });
  expect(getGeneration(db, generationId)).toMatchObject({ kind: 'rewrite', target_id: rewriteId, status: 'done' });
  expect(pendingRewrite(db, draftId)).toMatchObject({
    id: rewriteId,
    draft_id: draftId,
    step_id: steps.latest(db, draftId).id,
    from_par: 2,
    to_par: 3,
    original: 'At the top, Mara counted three gulls on the rail.\n\nShe lit the lamp and the fog drew back.',
    instruction: 'Calmer.',
    finding_id: null,
    text: 'Rewritten.',
    state: 'pending',
  });
  const pending = { status: 409, message: REWRITE_PENDING_TEXT };
  expect(refusal(() => saveDraftEdit(db, draftId, 'x'))).toEqual(pending);
  expect(refusal(() => revertDraft(db, draftId))).toEqual(pending);
  expect(refusal(() => applyPatch(db, findingId))).toEqual(pending);
  expect(refusal(() => startCheck(db, ENV, draftId))).toEqual(pending);
  expect(refusal(() => startRewrite(db, ENV, draftId, { from: 1, to: 1, instruction: '' }))).toEqual(pending);
  expect(refusal(() => accept(db, draftId, undefined))).toEqual(pending);
  expect(text(db, draftId)).toBe(TEXT);
});

test('the text is locked while the writer is still streaming the rewrite', async () => {
  const { db, draftId } = setup({ replies: [{ stream: [chunk('Slow'), { delayMs: 300 }, chunk(' text.'), '[DONE]'] }] });
  const { generationId } = startRewrite(db, ENV, draftId, { from: 1, to: 1, instruction: '' });
  expect(refusal(() => saveDraftEdit(db, draftId, 'x'))).toEqual({ status: 409, message: REWRITE_PENDING_TEXT });
  expect(refusal(() => useRewrite(db, pendingRewrite(db, draftId)!.id))).toEqual({ status: 409, message: BUSY_TEXT });
  await ended(db, generationId);
});

test('use replaces only the run, adds a rewrite step and marks the finding fixed', async () => {
  const { db, draftId } = setup({ replies: [streamed('\nTwo gulls sat on the rail.\n\nThe keeper watched them.\n')] });
  const findingId = addFinding(db, draftId, 2, 'three gulls');
  const { rewriteId } = await rewrite(db, draftId, { from: 2, to: 2, instruction: 'Fewer gulls.', findingId });
  useRewrite(db, rewriteId);
  expect(text(db, draftId)).toBe(
    'The keeper climbed the stairs with two lamps.\n\nTwo gulls sat on the rail.\n\nThe keeper watched them.\n\nShe lit the lamp and the fog drew back.',
  );
  const last = steps.latest(db, draftId);
  expect([last.kind, last.note]).toEqual(['rewrite', 'Fewer gulls.']);
  expect(findings.get(db, findingId)).toMatchObject({ state: 'fixed', fixed_step_id: last.id });
  expect(pendingRewrite(db, draftId)).toBeNull();
  expect(db.query('SELECT state FROM rewrites WHERE id = ?').get(rewriteId)).toEqual({ state: 'used' });
  saveDraftEdit(db, draftId, 'Unlocked again.');
  expect(text(db, draftId)).toBe('Unlocked again.');
});

test('a finding that is not open is left as it is', async () => {
  const { db, draftId } = setup();
  const findingId = addFinding(db, draftId, 2, 'three gulls');
  db.query("UPDATE findings SET state = 'kept' WHERE id = ?").run(findingId);
  const { rewriteId } = await rewrite(db, draftId, { from: 2, to: 2, instruction: '', findingId });
  useRewrite(db, rewriteId);
  expect(findings.get(db, findingId)).toMatchObject({ state: 'kept', fixed_step_id: null });
});

test('a blank reply is refused and the rewrite stays pending', async () => {
  const { db, draftId } = setup({ replies: [streamed('  \n\n ')] });
  const { rewriteId } = await rewrite(db, draftId, { from: 1, to: 1, instruction: '' });
  const before = steps.list(db, draftId).length;
  expect(refusal(() => useRewrite(db, rewriteId))).toEqual({ status: 409, message: 'The writer returned nothing. Try again or discard it.' });
  expect(pendingRewrite(db, draftId)!.id).toBe(rewriteId);
  expect(steps.list(db, draftId).length).toBe(before);
});

test('use after discard is gone; discard unlocks the text', async () => {
  const { db, draftId } = setup();
  const { rewriteId } = await rewrite(db, draftId, { from: 1, to: 1, instruction: '' });
  discardRewrite(db, rewriteId);
  expect(pendingRewrite(db, draftId)).toBeNull();
  expect(db.query('SELECT state FROM rewrites WHERE id = ?').get(rewriteId)).toEqual({ state: 'discarded' });
  const gone = { status: 409, message: 'This rewrite is gone; reload the page' };
  expect(refusal(() => useRewrite(db, rewriteId))).toEqual(gone);
  expect(refusal(() => useRewrite(db, 99999))).toEqual(gone);
  expect(refusal(() => discardRewrite(db, rewriteId))).toEqual(gone);
  expect(text(db, draftId)).toBe(TEXT);
  saveDraftEdit(db, draftId, 'Edited.');
  expect(text(db, draftId)).toBe('Edited.');
});

test('a stale step refuses use with the changed sentence and leaves the text', async () => {
  const { db, draftId } = setup();
  const { rewriteId } = await rewrite(db, draftId, { from: 1, to: 1, instruction: '' });
  db.query('UPDATE rewrites SET step_id = step_id - 1 WHERE id = ?').run(rewriteId);
  const before = steps.list(db, draftId).length;
  expect(refusal(() => useRewrite(db, rewriteId))).toEqual({ status: 409, message: 'The text changed since this rewrite was made. Discard it and try again.' });
  expect(text(db, draftId)).toBe(TEXT);
  expect(steps.list(db, draftId).length).toBe(before);
  expect(pendingRewrite(db, draftId)!.id).toBe(rewriteId);
});

test('an interrupted rewrite stays pending with its partial text and can be discarded', () => {
  const { db, threadId, draftId } = setup();
  const stepId = steps.latest(db, draftId).id;
  const rewriteId = Number(
    db
      .query("INSERT INTO rewrites (draft_id, step_id, from_par, to_par, original, instruction, text) VALUES (?, ?, 1, 1, 'o', '', 'Half a sen')")
      .run(draftId, stepId).lastInsertRowid,
  );
  db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES ('rewrite', ?, ?, 'streaming', '{}')").run(threadId, rewriteId);
  markInterrupted(db);
  expect(pendingRewrite(db, draftId)).toMatchObject({ id: rewriteId, text: 'Half a sen', state: 'pending' });
  expect(refusal(() => saveDraftEdit(db, draftId, 'x'))).toEqual({ status: 409, message: REWRITE_PENDING_TEXT });
  discardRewrite(db, rewriteId);
  expect(pendingRewrite(db, draftId)).toBeNull();
  saveDraftEdit(db, draftId, 'Edited.');
  expect(text(db, draftId)).toBe('Edited.');
});

test('bad ranges are refused and nothing starts', () => {
  const { db, draftId } = setup();
  const bad = { status: 400, message: 'Choose at least one paragraph to rewrite.' };
  for (const [from, to] of [[0, 1], [2, 1], [1, 4], [1.5, 2], [-1, -1]] as const) {
    expect(refusal(() => startRewrite(db, ENV, draftId, { from, to, instruction: '' }))).toEqual(bad);
  }
  expect(pendingRewrite(db, draftId)).toBeNull();
  expect(db.query('SELECT COUNT(*) AS n FROM rewrites').get()).toEqual({ n: 0 });
});

test('an unconfigured writer is refused like generate', () => {
  const { db, storyId, draftId } = setup();
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: null });
  expect(refusal(() => startRewrite(db, ENV, draftId, { from: 1, to: 1, instruction: '' }))).toEqual({ status: 400, message: 'Set a connection and model for the writer first' });
  expect(db.query('SELECT COUNT(*) AS n FROM rewrites').get()).toEqual({ n: 0 });
});
