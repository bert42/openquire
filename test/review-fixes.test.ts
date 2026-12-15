import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections } from '../src/lib/server/connections/repo';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { ACCEPTED_TEXT, BUSY_TEXT, UserError } from '../src/lib/server/errors';
import { applyPatch, assertEditable, findings, goBack, setKept, startCheck } from '../src/lib/server/review/checks';
import { editorSettings } from '../src/lib/server/models/settings';
import { steps } from '../src/lib/server/review/steps';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { currentText, drafts } from '../src/lib/server/workbench/drafts';
import { getGeneration, subscribe } from '../src/lib/server/workbench/generations';
import { revertDraft } from '../src/lib/server/workbench/actions';
import { threads } from '../src/lib/server/workbench/threads';
import { testDb } from './helpers/db';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';

setDefaultTimeout(20_000);

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const TEXT = 'The keeper climbed the stairs with two lamps.\n\nAt the top, Mara counted three gulls on the rail.\n\nShe lit the lamp and the fog drew back.';
const chunk = (content: string) => ({ choices: [{ delta: { content } }] });
const streamed = (text: string): MockReply => ({ stream: [chunk(text), { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } }, '[DONE]'] });
const reply = (...list: object[]) => streamed(JSON.stringify({ findings: list }));
const found = (paragraph: number, quote: string, patch: string | null) => ({ paragraph, quote, category: 'count', title: `Fix ${quote}`, explanation: 'Because.', patch });

/** A story, a draft holding text, an editor on a mock provider answering with the queued replies. */
function setup(opts: { replies?: MockReply[]; text?: string } = {}) {
  const queue = [...(opts.replies ?? [])];
  const m = startMockOpenAI({ chat: () => queue.shift() ?? streamed('{"findings":[]}') });
  stops.push(m.stop);
  const db = testDb();
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Lighthouse', newCharacters: ['Mara'] });
  chapters.add(db, storyId, 'Chapter one: the keeper has two lamps.', 'generated');
  const thread = threads.active(db, storyId);
  const draft = drafts.create(db, thread.id, 'g');
  db.query('UPDATE drafts SET generated_text = ? WHERE id = ?').run(opts.text ?? TEXT, draft.id);
  const cid = connections.save(db, { name: 'Mock', baseUrl: m.url });
  editorSettings.update(db, editorSettings.global(db).id, { connection_id: cid, model: 'editor-model' });
  return { db, threadId: thread.id, draftId: draft.id };
}

/** Inserts an open finding straight into the table and returns its id. */
function addFinding(db: Database, draftId: number, paragraph: number, quote: string, patch: string | null): number {
  const seq = (db.query('SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM findings WHERE draft_id = ?').get(draftId) as { s: number }).s;
  return Number(
    db
      .query("INSERT INTO findings (draft_id, seq, paragraph, quote, category, title, explanation, patch) VALUES (?, ?, ?, ?, 'count', ?, 'Because.', ?)")
      .run(draftId, seq, paragraph, quote, `Fix ${quote}`, patch).lastInsertRowid,
  );
}

/** The UserError a call throws, as status and message. */
function refusal(fn: () => unknown) {
  try {
    fn();
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return { status: e.status, message: e.message };
  }
  throw new Error('expected a refusal');
}

/** Starts a check and waits for it to end. */
async function check(db: Database, draftId: number) {
  const r = startCheck(db, {}, draftId);
  await new Promise<void>((resolve) => {
    if (!['pending', 'streaming'].includes(getGeneration(db, r.generationId)!.status)) return resolve();
    subscribe(db, r.generationId, { onDelta() {}, onEnd: () => resolve() });
  });
}

const text = (db: Database, draftId: number) => currentText(drafts.get(db, draftId)!);

test('a patch replaces only the located span, adds a patch step and marks the finding fixed', () => {
  const { db, draftId } = setup();
  const id = addFinding(db, draftId, 2, 'three gulls', 'four gulls');
  applyPatch(db, id);
  expect(text(db, draftId)).toBe(TEXT.replace('three gulls', 'four gulls'));
  const all = steps.list(db, draftId);
  expect(all.map((s) => s.kind)).toEqual(['generated', 'patch']);
  expect(all[1]!.note).toBe('Fix three gulls');
  const f = findings.get(db, id)!;
  expect(f.state).toBe('fixed');
  expect(f.fixed_step_id).toBe(all[1]!.id);
});

test('a quote in two paragraphs changes only the finding\'s paragraph', () => {
  const { db, draftId } = setup({ text: 'One lamp burned.\n\nOne lamp burned.' });
  applyPatch(db, addFinding(db, draftId, 2, 'One lamp', 'Two lamps'));
  expect(text(db, draftId)).toBe('One lamp burned.\n\nTwo lamps burned.');
});

test('a finding replaced by a second check is gone: nothing changes', async () => {
  const { db, draftId } = setup({ replies: [reply(found(2, 'three gulls', 'four gulls'), found(3, 'the fog', 'fog')), reply(found(1, 'two lamps', 'three lamps'))] });
  await check(db, draftId);
  const old = findings.list(db, draftId).at(-1)!;
  await check(db, draftId);
  expect(findings.get(db, old.id)).toBeNull();
  const before = steps.list(db, draftId).length;
  expect(refusal(() => applyPatch(db, old.id))).toEqual({ status: 409, message: 'This finding is gone; reload the page' });
  expect(refusal(() => setKept(db, old.id, true))).toEqual({ status: 409, message: 'This finding is gone; reload the page' });
  expect(text(db, draftId)).toBe(TEXT);
  expect(steps.list(db, draftId).length).toBe(before);
});

test('a fixed finding cannot be patched again', () => {
  const { db, draftId } = setup();
  const id = addFinding(db, draftId, 2, 'three gulls', 'four gulls');
  applyPatch(db, id);
  const before = steps.list(db, draftId).length;
  expect(refusal(() => applyPatch(db, id))).toEqual({ status: 409, message: 'This finding is already fixed.' });
  expect(text(db, draftId)).toBe(TEXT.replace('three gulls', 'four gulls'));
  expect(steps.list(db, draftId).length).toBe(before);
});

test('a finding without a patch refuses', () => {
  const { db, draftId } = setup();
  expect(refusal(() => applyPatch(db, addFinding(db, draftId, 2, 'three gulls', null)))).toEqual({ status: 409, message: 'This finding has no patch.' });
});

test('a patch whose quote was edited away refuses and leaves the text', () => {
  const { db, draftId } = setup();
  const id = addFinding(db, draftId, 2, 'three gulls', 'four gulls');
  steps.record(db, draftId, 'edit', TEXT.replace('three gulls', 'a gull'));
  const before = steps.list(db, draftId).length;
  expect(refusal(() => applyPatch(db, id))).toEqual({ status: 409, message: 'This passage has changed since the check. Check again.' });
  expect(text(db, draftId)).toBe(TEXT.replace('three gulls', 'a gull'));
  expect(steps.list(db, draftId).length).toBe(before);
  expect(findings.get(db, id)!.state).toBe('open');
});

test('keep and unkeep toggle; a fixed finding cannot be kept', () => {
  const { db, draftId } = setup();
  const id = addFinding(db, draftId, 2, 'three gulls', 'four gulls');
  setKept(db, id, true);
  expect(findings.get(db, id)!.state).toBe('kept');
  setKept(db, id, false);
  expect(findings.get(db, id)!.state).toBe('open');
  applyPatch(db, id);
  expect(refusal(() => setKept(db, id, true))).toEqual({ status: 409, message: 'This finding is already fixed.' });
  expect(findings.get(db, id)!.state).toBe('fixed');
});

test('going back to before a patch reopens it; going forward again fixes it', () => {
  const { db, draftId } = setup();
  const id = addFinding(db, draftId, 2, 'three gulls', 'four gulls');
  applyPatch(db, id);
  const [first, patched] = steps.list(db, draftId);
  goBack(db, draftId, first!.id);
  expect(text(db, draftId)).toBe(TEXT);
  const f = findings.get(db, id)!;
  expect(f.state).toBe('open');
  expect(f.fixed_step_id).toBe(patched!.id);
  goBack(db, draftId, patched!.id);
  expect(text(db, draftId)).toBe(TEXT.replace('three gulls', 'four gulls'));
  expect(findings.get(db, id)!.state).toBe('fixed');
});

test('going back to a step after the patch leaves it fixed; kept findings are untouched', () => {
  const { db, draftId } = setup();
  const id = addFinding(db, draftId, 2, 'three gulls', 'four gulls');
  const keptId = addFinding(db, draftId, 1, 'two lamps', null);
  setKept(db, keptId, true);
  applyPatch(db, id);
  const edited = steps.record(db, draftId, 'edit', TEXT.replace('three gulls', 'four gulls') + ' The end.');
  goBack(db, draftId, edited.id);
  expect(findings.get(db, id)!.state).toBe('fixed');
  goBack(db, draftId, steps.list(db, draftId)[0]!.id);
  expect(findings.get(db, id)!.state).toBe('open');
  expect(findings.get(db, keptId)!.state).toBe('kept');
});

test('a step of another draft is not found', () => {
  const { db, threadId, draftId } = setup();
  const other = drafts.create(db, threadId, 'g2');
  const foreign = steps.latest(db, other.id);
  expect(refusal(() => goBack(db, draftId, foreign.id))).toEqual({ status: 404, message: 'Step not found' });
  expect(refusal(() => goBack(db, draftId, 99999))).toEqual({ status: 404, message: 'Step not found' });
});

test('assertEditable: unknown, archived and busy drafts are refused', () => {
  const { db, threadId, draftId } = setup();
  const id = addFinding(db, draftId, 2, 'three gulls', 'four gulls');
  expect(assertEditable(db, draftId).id).toBe(draftId);
  expect(refusal(() => assertEditable(db, 99999))).toEqual({ status: 404, message: 'Draft not found' });
  db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES ('draft', ?, ?, 'streaming', '{}')").run(threadId, draftId);
  for (const act of [() => applyPatch(db, id), () => setKept(db, id, true), () => goBack(db, draftId, steps.latest(db, draftId).id)]) {
    expect(refusal(act)).toEqual({ status: 409, message: BUSY_TEXT });
  }
  db.query("UPDATE generations SET status = 'done'").run();
  db.query("UPDATE threads SET archived_at = datetime('now') WHERE id = ?").run(threadId);
  for (const act of [() => applyPatch(db, id), () => setKept(db, id, true), () => goBack(db, draftId, steps.latest(db, draftId).id)]) {
    expect(refusal(act)).toEqual({ status: 409, message: ACCEPTED_TEXT });
  }
});


// --- fixed findings follow the text (final review I1) ----------------------------------------------------------------

test('Revert to generated after a patch reopens the finding (its quote is back)', () => {
  const { db, draftId } = setup();
  const id = addFinding(db, draftId, 2, 'three gulls', 'four gulls');
  applyPatch(db, id);
  revertDraft(db, draftId);
  expect(text(db, draftId)).toBe(TEXT);
  expect(findings.get(db, id)!.state).toBe('open');
});

test('a patch whose old wording was typed back is re-reported by Check again, not hidden', async () => {
  const { db, draftId } = setup({ replies: [reply(found(2, 'three gulls', 'four gulls'))] });
  const id = addFinding(db, draftId, 2, 'three gulls', 'four gulls');
  applyPatch(db, id);
  steps.record(db, draftId, 'edit', TEXT, { coalesce: true });
  await check(db, draftId);
  expect(findings.get(db, id)).toBeNull();
  expect(findings.list(db, draftId).map((f) => [f.quote, f.state])).toEqual([['three gulls', 'open']]);
});

test('Check again keeps a fixed finding whose quote stays out of the text, and adds an equal one again', async () => {
  const { db, draftId } = setup({ replies: [reply(found(2, 'three gulls', 'four gulls'))] });
  const id = addFinding(db, draftId, 2, 'three gulls', 'four gulls');
  applyPatch(db, id);
  await check(db, draftId);
  expect(findings.get(db, id)!.state).toBe('fixed');
  // the quote is not in the text, so the new one is unlocated; only a kept one with the same quote holds it back
  expect(findings.list(db, draftId).map((f) => [f.quote, f.state])).toEqual([
    ['three gulls', 'fixed'],
    ['three gulls', 'open'],
  ]);
});

test('going back across branches: a fixed finding whose quote is in the target text is open', () => {
  const { db, draftId } = setup();
  const a = addFinding(db, draftId, 2, 'three gulls', 'four gulls');
  const b = addFinding(db, draftId, 1, 'two lamps', 'one lamp');
  const first = steps.latest(db, draftId);
  applyPatch(db, a);
  const afterA = steps.latest(db, draftId);
  goBack(db, draftId, first.id);
  expect(findings.get(db, a)!.state).toBe('open');
  applyPatch(db, b);
  const afterB = steps.latest(db, draftId);
  goBack(db, draftId, afterA.id);
  expect([findings.get(db, a)!.state, findings.get(db, b)!.state]).toEqual(['fixed', 'open']);
  goBack(db, draftId, afterB.id);
  expect(text(db, draftId)).toBe(TEXT.replace('two lamps', 'one lamp'));
  expect([findings.get(db, a)!.state, findings.get(db, b)!.state]).toEqual(['open', 'fixed']);
});

test('goBack leaves a kept finding with a fixed step alone; reopening it lands on the state the text gives', () => {
  const { db, draftId } = setup();
  const id = addFinding(db, draftId, 2, 'three gulls', 'four gulls');
  const first = steps.latest(db, draftId);
  applyPatch(db, id);
  const patched = steps.latest(db, draftId);
  goBack(db, draftId, first.id);
  setKept(db, id, true);
  goBack(db, draftId, patched.id);
  expect(findings.get(db, id)).toMatchObject({ state: 'kept', fixed_step_id: patched.id });
  setKept(db, id, false);
  expect(findings.get(db, id)!.state).toBe('fixed');
  // and where its quote is in the text, reopening gives open
  const other = addFinding(db, draftId, 1, 'two lamps', 'one lamp');
  applyPatch(db, other);
  goBack(db, draftId, patched.id);
  setKept(db, other, true);
  setKept(db, other, false);
  expect(findings.get(db, other)!.state).toBe('open');
});
