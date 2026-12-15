import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections } from '../src/lib/server/connections/repo';
import { createData } from '../src/lib/server/data';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import { findings } from '../src/lib/server/review/checks';
import { editorSettings, writerSettings } from '../src/lib/server/models/settings';
import { steps } from '../src/lib/server/review/steps';
import { characters } from '../src/lib/server/characters/repo';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { workbenchState } from '../src/lib/server/workbench/actions';
import { drafts } from '../src/lib/server/workbench/drafts';
import { getGeneration, subscribe } from '../src/lib/server/workbench/generations';
import { threads } from '../src/lib/server/workbench/threads';
import { testDb } from './helpers/db';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';

setDefaultTimeout(20_000);

const ENV: Record<string, string | undefined> = {};
const OTHER = LOCAL_OWNER_ID + 1;
const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const TEXT = 'The keeper climbed the stairs with two lamps.\n\nAt the top, Mara counted three gulls on the rail.\n\nShe lit the lamp and the fog drew back.';
const chunk = (content: string) => ({ choices: [{ delta: { content } }] });
const streamed = (text: string): MockReply => ({ stream: [chunk(text.slice(0, 10)), chunk(text.slice(10)), { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } }, '[DONE]'] });
const finding = (paragraph: number, quote: string, category: string, title: string, patch: string | null = null) => ({ paragraph, quote, category, title, explanation: `About ${title}.`, patch });
const FINDINGS = streamed(
  JSON.stringify({
    findings: [
      finding(2, 'three gulls', 'count', 'Gull count', 'two gulls'),
      finding(1, 'with two lamps', 'physical_state', 'Lamps'),
      finding(3, 'not in the text at all', 'continuity', 'Fog'),
    ],
  }),
);

/**
 * A story with two chapters and a draft of chapter 3 holding TEXT; the writer and the editor talk to a mock provider
 * answering with the queued replies in turn (then "Rewritten." for a rewrite, else no findings).
 */
function setup(opts: { replies?: MockReply[] } = {}) {
  const queue = [...(opts.replies ?? [])];
  const m = startMockOpenAI({ chat: () => queue.shift() ?? streamed('{"findings":[]}') });
  stops.push(m.stop);
  const db = testDb();
  const storyId = stories.create(db, LOCAL_OWNER_ID, { title: 'The Lighthouse', newCharacters: ['Mara'] });
  const one = chapters.add(db, storyId, 'Chapter one: the keeper has two lamps.', 'generated');
  chapters.add(db, storyId, 'Chapter two: the gulls arrive.', 'generated');
  const cid = connections.save(db, { name: 'Mock', baseUrl: m.url });
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: cid, model: 'writer-model' });
  editorSettings.update(db, editorSettings.global(db).id, { connection_id: cid, model: 'editor-model', context_length: 1000 });
  const thread = threads.active(db, storyId);
  const draft = drafts.create(db, thread.id, 'g');
  db.query('UPDATE drafts SET generated_text = ? WHERE id = ?').run(TEXT, draft.id);
  const gen = db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES ('draft', ?, ?, 'done', '{}')").run(thread.id, draft.id);
  return { db, data: createData(db, ENV), storyId, chapterId: one.id, threadId: thread.id, draftId: draft.id, draftGenerationId: Number(gen.lastInsertRowid) };
}

/** Resolves once the generation has ended (its onEnd has run by then). */
function ended(db: Database, id: number): Promise<string> {
  return new Promise((resolve) => {
    const row = getGeneration(db, id)!;
    if (!['pending', 'streaming'].includes(row.status)) return resolve(row.status);
    subscribe(db, id, { onDelta() {}, onEnd: (s) => resolve(s) });
  });
}

/** The rejection of a promise, as status and message. */
async function refusal(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err) => err,
  );
  if (!(e instanceof UserError)) throw new Error(`expected a refusal, got ${e}`);
  return { status: e.status as number, message: e.message };
}

test('state of a fresh draft: no check, one step, the text in paragraphs, editor configured', async () => {
  const { data, storyId, threadId, draftId } = setup();
  const s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.story).toEqual({ id: storyId, title: 'The Lighthouse' });
  expect(s.kind).toBe('next');
  expect(s.draft).toEqual({ id: draftId, threadId, version: 1, text: TEXT, incomplete: false, base: `${s.steps[0]!.id}.0` });
  expect(s.chapter).toEqual({ id: null, number: 3, title: null });
  expect(s.closed).toBe(false);
  expect(s.paragraphs.map((p) => [p.n, p.source])).toEqual([
    [1, 'The keeper climbed the stairs with two lamps.'],
    [2, 'At the top, Mara counted three gulls on the rail.'],
    [3, 'She lit the lamp and the fog drew back.'],
  ]);
  expect(s.paragraphs[0]!.html).toContain('<p>The keeper climbed');
  expect(s.findings).toEqual([]);
  expect(s.counts).toEqual({ open: 0, fixed: 0, kept: 0, outdated: 0 });
  expect(s.check).toBeNull();
  expect(s.rewrite).toBeNull();
  expect(s.steps.map((x) => [x.seq, x.kind, x.current])).toEqual([[1, 'generated', true]]);
  expect(s.editor.configured).toBe(true);
  expect(s.editor.settingsHref).toBe('/settings/editor');
  expect(s.editor.meter.limit).toBe(1000);
  expect(s.editor.meter.estimate).toBeGreaterThan(0);
  expect(s.editor.meter.level).toBe(s.editor.meter.estimate >= 850 ? 'over' : s.editor.meter.estimate >= 700 ? 'warn' : 'ok');
  expect(s.chapterChanged).toBe(false);
  expect(s.backHref).toBe(`/stories/${storyId}`);
});

test('state: the meter level follows the workbench thresholds, and an unconfigured editor links to its settings', async () => {
  const { db, data, storyId, draftId } = setup();
  editorSettings.update(db, editorSettings.global(db).id, { context_length: 10 });
  expect((await data.review.state(LOCAL_OWNER_ID, draftId))!.editor.meter.level).toBe('over');
  editorSettings.setOverride(db, storyId, true);
  const own = editorSettings.override(db, storyId)!;
  db.query('UPDATE model_settings SET model = NULL, context_length = NULL WHERE id = ?').run(own.id);
  const s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.editor.configured).toBe(false);
  expect(s.editor.settingsHref).toBe(`/stories/${storyId}/editor`);
  expect(s.editor.meter.level).toBe('none');
});

test('state after a check: findings numbered, located, counted; the check is shown', async () => {
  const { db, data, draftId } = setup({ replies: [FINDINGS] });
  const r = await data.review.check(LOCAL_OWNER_ID, draftId);
  await ended(db, r.generationId);
  const s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.findings.map((f) => [f.n, f.title, f.paragraph, f.located, f.outdated, f.state, f.patch])).toEqual([
    [1, 'Gull count', 2, true, false, 'open', 'two gulls'],
    [2, 'Lamps', 1, true, false, 'open', null],
    // never in the checked text: not located, but open (not outdated) and counted
    [3, 'Fog', 3, false, false, 'open', null],
  ]);
  expect(s.findings[0]).toMatchObject({ quote: 'three gulls', category: 'count', explanation: 'About Gull count.' });
  expect(s.counts).toEqual({ open: 3, fixed: 0, kept: 0, outdated: 0 });
  expect(s.check).toMatchObject({ id: r.checkId, outcome: 'ok', stale: false, reply: null, found: 3 });
  expect(s.check!.generation).toMatchObject({ id: r.generationId, status: 'done', live: false });
});

test('state: kept findings come last, fixed stay in order, an edited quote makes a finding outdated, an edit makes the check stale', async () => {
  const { db, data, draftId } = setup({ replies: [FINDINGS] });
  await ended(db, (await data.review.check(LOCAL_OWNER_ID, draftId)).generationId);
  const [gulls, lamps] = findings.list(db, draftId);
  await data.review.setKept(LOCAL_OWNER_ID, gulls!.id, true);
  let s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.findings.map((f) => [f.n, f.title, f.state])).toEqual([
    [1, 'Lamps', 'open'],
    [2, 'Fog', 'open'],
    [3, 'Gull count', 'kept'],
  ]);
  await data.review.setKept(LOCAL_OWNER_ID, gulls!.id, false);
  await data.review.applyPatch(LOCAL_OWNER_ID, gulls!.id);
  s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.findings.map((f) => [f.title, f.state])).toEqual([
    ['Gull count', 'fixed'],
    ['Lamps', 'open'],
    ['Fog', 'open'],
  ]);
  expect(s.check!.stale).toBe(true);
  expect(s.steps.map((x) => [x.seq, x.kind, x.note, x.current])).toEqual([
    [2, 'patch', 'Gull count', true],
    [1, 'generated', '', false],
  ]);
  // The lamps sentence moves into paragraph 2: located there now.
  await data.review.saveText(LOCAL_OWNER_ID, draftId, 'A new opening.\n\nThe keeper climbed the stairs with two lamps.');
  s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.findings.find((f) => f.id === lamps!.id)).toMatchObject({ paragraph: 2, located: true, outdated: false });
  await data.review.saveText(LOCAL_OWNER_ID, draftId, 'Nothing of it is left.');
  s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.findings.find((f) => f.id === lamps!.id)).toMatchObject({ paragraph: 1, located: false, outdated: true });
  // Fog's quote was never in the checked text: still open, never outdated
  expect(s.findings.find((f) => f.title === 'Fog')).toMatchObject({ located: false, outdated: false, state: 'open' });
  expect(s.counts).toEqual({ open: 1, fixed: 1, kept: 0, outdated: 1 });
});

test('state: a hand edit right after a check of an edit step makes the check stale', async () => {
  const { db, data, draftId } = setup();
  await data.review.saveText(LOCAL_OWNER_ID, draftId, 'An edited opening.');
  await ended(db, (await data.review.check(LOCAL_OWNER_ID, draftId)).generationId);
  expect((await data.review.state(LOCAL_OWNER_ID, draftId))!.check!.stale).toBe(false);
  await data.review.saveText(LOCAL_OWNER_ID, draftId, 'An edited opening, edited again.');
  const s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.check!.stale).toBe(true);
  expect(s.steps.map((x) => [x.kind, x.current])).toEqual([
    ['edit', true],
    ['edit', false],
    ['generated', false],
  ]);
});

test('state: an unreadable reply is shown with the check; a pending rewrite is shown with its generation', async () => {
  const { db, data, draftId } = setup({ replies: [streamed('I could not do that.'), streamed('Two gulls sat on the rail.')] });
  await ended(db, (await data.review.check(LOCAL_OWNER_ID, draftId)).generationId);
  let s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.check).toMatchObject({ outcome: 'unreadable', reply: 'I could not do that.' });
  const r = await data.review.startRewrite(LOCAL_OWNER_ID, draftId, { from: 2, to: 2, instruction: 'Fewer gulls.' });
  await ended(db, r.generationId);
  s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.rewrite).toMatchObject({
    id: r.rewriteId,
    from: 2,
    to: 2,
    instruction: 'Fewer gulls.',
    original: 'At the top, Mara counted three gulls on the rail.',
    text: 'Two gulls sat on the rail.',
    findingId: null,
  });
  expect(s.rewrite!.html).toContain('<p>Two gulls');
  expect(s.rewrite!.generation).toMatchObject({ id: r.generationId, status: 'done', live: false });
  await data.review.useRewrite(LOCAL_OWNER_ID, r.rewriteId);
  s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.rewrite).toBeNull();
  expect(s.paragraphs[1]!.source).toBe('Two gulls sat on the rail.');
});

test('state of a rework: its chapter, the way back to it, and whether the chapter changed', async () => {
  const { db, data, storyId, chapterId } = setup();
  expect(await data.review.reworkOf(LOCAL_OWNER_ID, chapterId)).toBeNull();
  const { draftId } = await data.review.openRework(LOCAL_OWNER_ID, chapterId);
  expect(await data.review.reworkOf(LOCAL_OWNER_ID, chapterId)).toEqual({ draftId });
  let s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.story.id).toBe(storyId);
  expect(s.kind).toBe('rework');
  expect(s.chapter).toEqual({ id: chapterId, number: 1, title: chapters.get(db, chapterId)!.title });
  expect(s.backHref).toBe(`/chapters/${chapterId}`);
  expect(s.chapterChanged).toBe(false);
  expect(s.steps.map((x) => x.kind)).toEqual(['seeded']);
  chapters.update(db, chapterId, 'Chapter one, changed elsewhere.', new Date(), false);
  s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.chapterChanged).toBe(true);
  expect(await data.review.saveRework(LOCAL_OWNER_ID, draftId, true)).toEqual({ chapterId, position: 1 });
  expect((await data.review.state(LOCAL_OWNER_ID, draftId))!.closed).toBe(true);
});

test('discardRework and accept go through the facade', async () => {
  const { data, storyId, chapterId, draftId } = setup();
  const rework = await data.review.openRework(LOCAL_OWNER_ID, chapterId);
  expect(await data.review.discardRework(LOCAL_OWNER_ID, rework.draftId)).toEqual({ chapterId });
  expect(await data.review.state(LOCAL_OWNER_ID, rework.draftId)).toBeNull();
  const accepted = await data.review.accept(LOCAL_OWNER_ID, draftId);
  expect(accepted).toMatchObject({ position: 3, storyId });
  expect((await data.review.state(LOCAL_OWNER_ID, draftId))!.closed).toBe(true);
});

test('state is null for an unknown or foreign draft, and while the draft is still being written', async () => {
  const { db, data, draftId, draftGenerationId } = setup();
  expect(await data.review.state(LOCAL_OWNER_ID, draftId + 100)).toBeNull();
  expect(await data.review.state(OTHER, draftId)).toBeNull();
  db.query("UPDATE generations SET status = 'streaming' WHERE id = ?").run(draftGenerationId);
  expect(await data.review.state(LOCAL_OWNER_ID, draftId)).toBeNull();
  expect(steps.list(db, draftId)).toHaveLength(1);
});

test('every review method refuses a foreign owner with a 404 and changes nothing', async () => {
  const { db, data, chapterId, draftId } = setup({ replies: [FINDINGS, streamed('Two gulls.')] });
  await ended(db, (await data.review.check(LOCAL_OWNER_ID, draftId)).generationId);
  const f = findings.list(db, draftId)[0]!;
  const r = await data.review.startRewrite(LOCAL_OWNER_ID, draftId, { from: 1, to: 1, instruction: '' });
  await ended(db, r.generationId);
  const step = steps.list(db, draftId)[0]!;
  const rework = await data.review.openRework(LOCAL_OWNER_ID, chapterId);
  const DRAFT = { status: 404, message: 'Draft not found' };
  const CHAPTER = { status: 404, message: 'Chapter not found' };
  const before = JSON.stringify(await data.review.state(LOCAL_OWNER_ID, draftId));
  expect(await refusal(data.review.check(OTHER, draftId))).toEqual(DRAFT);
  expect(await refusal(data.review.applyPatch(OTHER, f.id))).toEqual(DRAFT);
  expect(await refusal(data.review.setKept(OTHER, f.id, true))).toEqual(DRAFT);
  expect(await refusal(data.review.goBack(OTHER, draftId, step.id))).toEqual(DRAFT);
  expect(await refusal(data.review.saveText(OTHER, draftId, 'Mine now.'))).toEqual(DRAFT);
  expect(await refusal(data.review.startRewrite(OTHER, draftId, { from: 1, to: 1, instruction: '' }))).toEqual(DRAFT);
  expect(await refusal(data.review.useRewrite(OTHER, r.rewriteId))).toEqual(DRAFT);
  expect(await refusal(data.review.discardRewrite(OTHER, r.rewriteId))).toEqual(DRAFT);
  expect(await refusal(data.review.reworkOf(OTHER, chapterId))).toEqual(CHAPTER);
  expect(await refusal(data.review.openRework(OTHER, chapterId))).toEqual(CHAPTER);
  expect(await refusal(data.review.saveRework(OTHER, rework.draftId, true))).toEqual(DRAFT);
  expect(await refusal(data.review.discardRework(OTHER, rework.draftId))).toEqual(DRAFT);
  expect(await refusal(data.review.accept(OTHER, draftId))).toEqual(DRAFT);
  expect(JSON.stringify(await data.review.state(LOCAL_OWNER_ID, draftId))).toBe(before);
  expect(await data.review.reworkOf(LOCAL_OWNER_ID, chapterId)).toEqual(rework);
});

test('unknown ids: a missing draft or chapter is a 404, a finding or rewrite that is gone keeps its 409', async () => {
  const { data, draftId, chapterId } = setup();
  expect(await refusal(data.review.check(LOCAL_OWNER_ID, draftId + 100))).toEqual({ status: 404, message: 'Draft not found' });
  expect(await refusal(data.review.openRework(LOCAL_OWNER_ID, chapterId + 100))).toEqual({ status: 404, message: 'Chapter not found' });
  expect((await refusal(data.review.applyPatch(LOCAL_OWNER_ID, 999))).status).toBe(409);
  expect((await refusal(data.review.useRewrite(LOCAL_OWNER_ID, 999))).status).toBe(409);
});

test('check.found is what the latest reply contained, not what is still open', async () => {
  const { db, data, draftId } = setup({ replies: [FINDINGS, streamed('{"findings":[]}'), streamed('I could not do that.')] });
  await ended(db, (await data.review.check(LOCAL_OWNER_ID, draftId)).generationId);
  // the user deals with every finding: none open, yet the check did find three
  for (const f of findings.list(db, draftId)) await data.review.setKept(LOCAL_OWNER_ID, f.id, true);
  let s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect([s.counts.open, s.check!.found]).toEqual([0, 3]);
  await ended(db, (await data.review.check(LOCAL_OWNER_ID, draftId)).generationId);
  s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.check).toMatchObject({ outcome: 'ok', found: 0 });
  await ended(db, (await data.review.check(LOCAL_OWNER_ID, draftId)).generationId);
  s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.check).toMatchObject({ outcome: 'unreadable', found: null });
});

test('the workbench draft carries the review summary', async () => {
  const { db, data, storyId, draftId } = setup({ replies: [FINDINGS] });
  expect(workbenchState(db, LOCAL_OWNER_ID, storyId)!.draft!.review).toEqual({ checked: false, open: 0 });
  await ended(db, (await data.review.check(LOCAL_OWNER_ID, draftId)).generationId);
  // the Fog finding's quote was never in the text: still open, so counted
  expect(workbenchState(db, LOCAL_OWNER_ID, storyId)!.draft!.review).toEqual({ checked: true, open: 3 });
  // an edit that removes a quote the check found makes that finding outdated: no longer counted
  await data.review.saveText(LOCAL_OWNER_ID, draftId, TEXT.replace('three gulls', 'some gulls'));
  expect(workbenchState(db, LOCAL_OWNER_ID, storyId)!.draft!.review).toEqual({ checked: true, open: 2 });
});

test('the review summary is checked only while the latest check of the draft finished ok', async () => {
  const { db, data, storyId, draftId } = setup({ replies: [FINDINGS, streamed('I could not do that.')] });
  await ended(db, (await data.review.check(LOCAL_OWNER_ID, draftId)).generationId);
  expect(workbenchState(db, LOCAL_OWNER_ID, storyId)!.draft!.review.checked).toBe(true);
  await ended(db, (await data.review.check(LOCAL_OWNER_ID, draftId)).generationId);
  // the newer check could not be read: the findings stay, but the draft no longer counts as checked
  expect(workbenchState(db, LOCAL_OWNER_ID, storyId)!.draft!.review).toEqual({ checked: false, open: 3 });
});

test('a hand edit of a saved rework names the rework', async () => {
  const { data, chapterId } = setup();
  const { draftId } = await data.review.openRework(LOCAL_OWNER_ID, chapterId);
  await data.review.saveRework(LOCAL_OWNER_ID, draftId, false);
  expect(await refusal(data.review.saveText(LOCAL_OWNER_ID, draftId, 'Later.'))).toEqual({ status: 409, message: 'This rework was already saved; reload the page' });
});


test('state: the paragraphs carry their gaps and the text its lead, so it is put back together exactly', async () => {
  const { db, data, draftId } = setup();
  const odd = '\n\nFirst line\nsecond line\n\n\n  \nThird.\r\n\r\nLast one.\n';
  db.query('UPDATE drafts SET generated_text = ? WHERE id = ?').run(odd, draftId);
  const s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.draft.text).toBe(odd);
  expect(s.lead).toBe('\n\n');
  expect(s.paragraphs.map((p) => p.gap)).toEqual(['\n\n\n  \n', '\r\n\r\n', '\n']);
  expect(s.lead + s.paragraphs.map((p) => p.source + p.gap).join('')).toBe(s.draft.text);
});

test('retryRewrite while the first rewrite still streams: the first is stopped and discarded, the second starts', async () => {
  const slow: MockReply = { stream: [chunk('Half a '), { delayMs: 8000 }, chunk('rewrite.'), { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } }, '[DONE]'] };
  const { db, data, draftId } = setup({ replies: [slow, streamed('Second try.')] });
  const first = await data.review.startRewrite(LOCAL_OWNER_ID, draftId, { from: 2, to: 3, instruction: 'Slowly.' });
  // the writer has started answering (the slow reply is the one in flight), and is now paused mid-stream
  await new Promise<void>((resolve) => subscribe(db, first.generationId, { onDelta: () => resolve(), onEnd() {} }));
  expect(getGeneration(db, first.generationId)!.status).toBe('streaming');
  const second = await data.review.retryRewrite(LOCAL_OWNER_ID, first.rewriteId, 'Again.');
  expect(second.rewriteId).not.toBe(first.rewriteId);
  expect(await ended(db, second.generationId)).toBe('done');
  expect(getGeneration(db, first.generationId)!.status).toBe('aborted');
  const s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.rewrite).toMatchObject({ id: second.rewriteId, from: 2, to: 3, instruction: 'Again.', text: 'Second try.' });
});

test('retryRewrite keeps the finding the rewrite was started from; it refuses a foreign or a gone rewrite', async () => {
  const { db, data, draftId } = setup({ replies: [streamed('First.'), streamed('Second.')] });
  const findingId = Number(
    db.query("INSERT INTO findings (draft_id, seq, paragraph, quote, category, title, explanation, patch) VALUES (?, 1, 2, 'three gulls', 'count', 'Gulls', 'Because.', NULL)").run(draftId).lastInsertRowid,
  );
  const first = await data.review.startRewrite(LOCAL_OWNER_ID, draftId, { from: 2, to: 2, instruction: 'Fewer gulls.', findingId });
  await ended(db, first.generationId);
  expect(await refusal(data.review.retryRewrite(OTHER, first.rewriteId, 'x'))).toEqual({ status: 404, message: 'Draft not found' });
  const second = await data.review.retryRewrite(LOCAL_OWNER_ID, first.rewriteId, '  Two gulls.  ');
  await ended(db, second.generationId);
  expect((await data.review.state(LOCAL_OWNER_ID, draftId))!.rewrite).toMatchObject({ from: 2, to: 2, instruction: 'Two gulls.', findingId });
  expect(await refusal(data.review.retryRewrite(LOCAL_OWNER_ID, first.rewriteId, 'x'))).toEqual({ status: 409, message: 'This rewrite is gone; reload the page' });
});

test('stepView: a step of the draft rendered, null for a step of another draft; a foreign draft is refused', async () => {
  const { data, draftId } = setup();
  await data.review.saveText(LOCAL_OWNER_ID, draftId, 'A *new* text.');
  const s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  const first = s.steps.at(-1)!;
  expect(await data.review.stepView(LOCAL_OWNER_ID, draftId, first.id)).toEqual({ id: first.id, html: expect.stringContaining('<p>The keeper climbed') });
  expect((await data.review.stepView(LOCAL_OWNER_ID, draftId, s.steps[0]!.id))!.html).toContain('<em>new</em>');
  expect(await data.review.stepView(LOCAL_OWNER_ID, draftId, 999_999)).toBeNull();
  expect(await refusal(data.review.stepView(OTHER, draftId, first.id))).toEqual({ status: 404, message: 'Draft not found' });
});

test('a closed next-chapter draft names the chapter it became, not the one after it', async () => {
  const { data, draftId } = setup();
  expect((await data.review.state(LOCAL_OWNER_ID, draftId))!.chapter.number).toBe(3);
  await data.review.accept(LOCAL_OWNER_ID, draftId);
  const s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.closed).toBe(true);
  expect(s.chapter.number).toBe(3);
});

test('the chapter lists flag the chapters with an open rework', async () => {
  const { data, storyId, chapterId } = setup();
  const flags = async () => (await data.workbench.state(LOCAL_OWNER_ID, storyId))!.chapters.map((c) => c.rework);
  expect(await flags()).toEqual([false, false]);
  expect(await data.review.reworking(storyId)).toEqual([]);
  const { draftId } = await data.review.openRework(LOCAL_OWNER_ID, chapterId);
  expect(await flags()).toEqual([true, false]);
  expect(await data.review.reworking(storyId)).toEqual([chapterId]);
  await data.review.saveRework(LOCAL_OWNER_ID, draftId, false);
  expect(await flags()).toEqual([false, false]);
  expect(await data.review.reworking(storyId)).toEqual([]);
});

test('a draft whose writer stopped or failed is incomplete', async () => {
  const { db, data, draftId, draftGenerationId } = setup();
  for (const [status, incomplete] of [['aborted', true], ['error', true], ['done', false]] as const) {
    db.query('UPDATE generations SET status = ? WHERE id = ?').run(status, draftGenerationId);
    expect((await data.review.state(LOCAL_OWNER_ID, draftId))!.draft.incomplete).toBe(incomplete);
  }
});


test('a fixed or outdated finding whose paragraph is beyond the text is shown at the last paragraph (final review S5)', async () => {
  const { db, data, draftId } = setup();
  const add = (paragraph: number, quote: string, state: string) =>
    db
      .query("INSERT INTO findings (draft_id, seq, paragraph, quote, category, title, explanation, state) VALUES (?, ?, ?, ?, 'count', ?, 'x', ?)")
      .run(draftId, paragraph * 10, paragraph, quote, quote, state);
  add(5, 'gone from the text', 'fixed');
  add(7, 'also gone', 'open');
  const s = (await data.review.state(LOCAL_OWNER_ID, draftId))!;
  expect(s.paragraphs.length).toBe(3);
  expect(s.findings.map((f) => [f.quote, f.paragraph])).toEqual([
    ['gone from the text', 3],
    ['also gone', 3],
  ]);
});
