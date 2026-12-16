import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections } from '../src/lib/server/connections/repo';
import { LOCAL_OWNER_ID, BRAINSTORM_TEMPLATE_V2, DEFAULT_BRAINSTORM_TEMPLATE } from '../src/lib/server/db';
import { DEFAULT_WRITER_PROMPT, writerSettings } from '../src/lib/server/models/settings';
import { cast } from '../src/lib/server/cast/repo';
import { ACCEPTED_TEXT, BUSY_TEXT, EDITOR_BUSY_TEXT, NOTES_BUSY_TEXT, PLAN_BUSY_TEXT, UserError, toUserError } from '../src/lib/server/errors';
import { stories } from '../src/lib/server/stories/repo';
import { chapterNumber, chapters } from '../src/lib/server/storyline/repo';
import * as actions from '../src/lib/server/workbench/actions';
import { accept, ask, draftFromAnswer, generate, guideFromAnswer, revertDraft, saveDraftEdit, selectDraft, setGuide, setQuestion, workbenchState } from '../src/lib/server/workbench/actions';
import { acceptDraft, DraftError, drafts } from '../src/lib/server/workbench/drafts';
import { abortGeneration, BusyError, getGeneration, isThreadBusy, StoryBusyError } from '../src/lib/server/workbench/generations';
import { steps } from '../src/lib/server/review/steps';
import { threads } from '../src/lib/server/workbench/threads';
import { requestView } from '../src/lib/server/services';
import { testDb } from './helpers/db';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';

setDefaultTimeout(20_000);

const OWNER = LOCAL_OWNER_ID;
/** The default brainstorm instruction as sent for a character called Mara. */
const BI = DEFAULT_BRAINSTORM_TEMPLATE.replaceAll('{{char}}', 'Mara');

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const chunk = (delta: object, finish?: string) => ({ choices: [{ delta, ...(finish ? { finish_reason: finish } : {}) }] });
const reply = (content: string, reasoning?: string): MockReply => ({
  stream: [...(reasoning ? [chunk({ reasoning })] : []), chunk({ content }, 'stop'), { choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } }, '[DONE]'],
});
const slow = (first = 'slow', delayMs = 300): MockReply => ({ stream: [chunk({ content: first }), { delayMs }, chunk({ content: ' reply' }, 'stop'), '[DONE]'] });

/**
 * A story whose character points at a mock provider; `replies` are used in order, the last one repeating.
 * @param opts configured: false leaves the character without connection and model; contextLength sets the limit;
 *   template sets the generate instruction
 */
function setup(replies: MockReply[], opts: { configured?: boolean; contextLength?: number; template?: string } = {}) {
  const m = startMockOpenAI({ chat: () => (replies.length > 1 ? replies.shift()! : replies[0]!) });
  stops.push(m.stop);
  const db = testDb();
  const storyId = stories.create(db, OWNER, { title: 'T', newCharacters: ['Mara'] });
  if (opts.configured !== false) {
    const connId = connections.save(db, { name: 'mock', baseUrl: m.url });
    writerSettings.update(db, writerSettings.global(db).id, { connection_id: connId, model: 'mock-model', context_length: opts.contextLength ?? null });
  }
  stories.update(db, OWNER, storyId, { generate_template: opts.template ?? 'Write chapter {n}. Guide: {guide}' });
  return { db, env: {} as Record<string, string | undefined>, storyId, threadId: threads.active(db, storyId).id, requests: m.requests };
}
type S = ReturnType<typeof setup>;

/** Waits until the thread has no running generation. */
async function idle(db: Database, threadId: number): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && isThreadBusy(db, threadId)) await Bun.sleep(10);
  expect(isThreadBusy(db, threadId)).toBe(false);
}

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

const sentBodies = (s: S) => s.requests.filter((r) => r.path === '/v1/chat/completions').map((r) => r.body);
const lastUser = (s: S) => {
  const body = sentBodies(s).at(-1) as { messages: { role: string; content: string }[] };
  return body.messages[body.messages.length - 1]!;
};
const state = (s: S) => workbenchState(s.db, OWNER, s.storyId)!;

// ---------- brainstorm (ported from legacy/test/brainstorm.test.ts) ----------

test('asking streams one answer into the answer area, stores both messages and saves the question', async () => {
  const s = setup([reply('Hello there')]);
  const { answerId, generationId } = ask(s.db, s.env, s.threadId, 'What if the inn burns?');
  const gen = getGeneration(s.db, generationId)!;
  expect([gen.kind, gen.target_id]).toEqual(['brainstorm', answerId]);
  expect(threads.get(s.db, s.threadId)!.question).toBe('What if the inn burns?');
  expect(state(s).answer!.generation!.live).toBe(true);
  await idle(s.db, s.threadId);
  const msgs = threads.messages(s.db, s.threadId);
  expect(msgs.map((m) => [m.role, m.content])).toEqual([
    ['user', 'What if the inn burns?'],
    ['assistant', 'Hello there'],
  ]);
  expect(msgs[1]!.model).toBe('mock-model');
  const a = state(s).answer!;
  expect(a.id).toBe(answerId);
  expect(a.content).toBe('Hello there');
  expect(a.generation).toEqual({ id: generationId, status: 'done', error: null, live: false });
});

test('the question box autosaves to the thread and keeps its text across page loads', () => {
  const s = setup([reply('x')]);
  setQuestion(s.db, s.threadId, 'Half a <b>thought</b>');
  expect(threads.get(s.db, s.threadId)!.question).toBe('Half a <b>thought</b>');
  expect(state(s).thread).toEqual({ id: s.threadId, question: 'Half a <b>thought</b>', guide: '', pov: { mode: 'story', characterId: null, effectiveId: null } });
  const missing = refusal(() => setQuestion(s.db, 9999, 'x'));
  expect([missing.status, missing.message]).toEqual([404, 'Thread not found']);
});

test('a second Ask sends only the current question: no earlier question or answer', async () => {
  const s = setup([reply('FIRST-ANSWER', 'R-SECRET'), reply('Second answer')]);
  chapters.add(s.db, s.storyId, 'C1', 'imported');
  ask(s.db, s.env, s.threadId, 'FIRST-QUESTION');
  await idle(s.db, s.threadId);
  const { generationId } = ask(s.db, s.env, s.threadId, 'second question');
  await idle(s.db, s.threadId);
  const second = sentBodies(s)[1]!;
  const contents = second.messages.map((m: { content: string }) => m.content).join('\n');
  expect(contents).not.toContain('FIRST-QUESTION');
  expect(contents).not.toContain('FIRST-ANSWER');
  expect(contents).not.toContain('R-SECRET');
  expect(second.messages).toEqual([{ role: 'system', content: `${DEFAULT_WRITER_PROMPT}\n\nStory title: T\n\n## Cast\n\n### Mara` }, { role: 'assistant', content: 'C1' }, { role: 'system', content: BI }, { role: 'user', content: 'second question' }]);
  // the "what was sent" view of the second answer shows no earlier Q&A either
  const view = JSON.stringify(requestView(s.db, generationId));
  expect(view).toContain('second question');
  expect(view).not.toContain('FIRST-QUESTION');
  expect(view).not.toContain('FIRST-ANSWER');
  // nothing is deleted: every Ask keeps its messages
  expect(threads.messages(s.db, s.threadId).map((m) => m.content)).toEqual(['FIRST-QUESTION', 'FIRST-ANSWER', 'second question', 'Second answer']);
  // only the latest answer is on the page
  expect(state(s).answer!.content).toBe('Second answer');
});

test('the request contains notes in system and chapters as assistant messages', async () => {
  const s = setup([reply('ok')]);
  stories.update(s.db, OWNER, s.storyId, { notes: 'N' });
  chapters.add(s.db, s.storyId, 'C1', 'imported');
  ask(s.db, s.env, s.threadId, 'hi');
  await idle(s.db, s.threadId);
  const body = sentBodies(s)[0]!;
  expect(body.messages[0].content).toContain('## Story notes\nN');
  expect(body.messages[1]).toEqual({ role: 'assistant', content: 'C1' });
  expect(body.messages.at(-1)).toEqual({ role: 'user', content: 'hi' });
});

test('a brainstorm request ends with the instruction (placeholders filled) right before the question', async () => {
  const s = setup([reply('ok')]);
  // a story made before slice 2 keeps the instruction that names {{char}}
  stories.update(s.db, OWNER, s.storyId, { notes: 'Notes for {{char}}', user_name: 'Bert', brainstorm_template: BRAINSTORM_TEMPLATE_V2 });
  chapters.add(s.db, s.storyId, 'C1', 'imported');
  const { generationId } = ask(s.db, s.env, s.threadId, 'what if?');
  await idle(s.db, s.threadId);
  const first = sentBodies(s)[0]!.messages;
  expect(first.at(-2).role).toBe('system');
  expect(first.at(-2).content).toContain("Answer as Mara's co-author");
  expect(first.at(-2).content).not.toContain('{{');
  expect(first.at(-1)).toEqual({ role: 'user', content: 'what if?' });
  expect(first[0].content).toContain('Notes for Mara');
  expect(stories.get(s.db, OWNER, s.storyId)!.notes).toBe('Notes for {{char}}');
  expect(requestView(s.db, generationId)!.messages.some((m) => m.content.includes('Answer as Mara'))).toBe(true);
  // an emptied instruction is not sent
  stories.update(s.db, OWNER, s.storyId, { brainstorm_template: ' ' });
  ask(s.db, s.env, s.threadId, 'more');
  await idle(s.db, s.threadId);
  expect(sentBodies(s)[1]!.messages.some((m: { role: string }, i: number, a: unknown[]) => m.role === 'system' && i === a.length - 2)).toBe(false);
});

test('reasoning is stored and shown collapsed with the answer', async () => {
  const s = setup([reply('First answer', 'R-SECRET')]);
  ask(s.db, s.env, s.threadId, 'one');
  await idle(s.db, s.threadId);
  expect(threads.messages(s.db, s.threadId)[1]!.reasoning).toBe('R-SECRET');
  expect(state(s).answer!.reasoning).toBe('R-SECRET');
});

test('the current draft is sent as an assistant message before the question', async () => {
  const s = setup([reply('ok')]);
  const d = Number(s.db.query("INSERT INTO drafts (thread_id, version, generated_text, edited_text, guide_snapshot) VALUES (?, 1, 'gen', 'edited', '')").run(s.threadId).lastInsertRowid);
  s.db.query('UPDATE threads SET selected_draft_id = ? WHERE id = ?').run(d, s.threadId);
  ask(s.db, s.env, s.threadId, 'thoughts?');
  await idle(s.db, s.threadId);
  const msgs = sentBodies(s)[0]!.messages;
  expect(msgs.at(-3)).toEqual({ role: 'assistant', content: '[Current draft of Chapter 1]\n\nedited' });
  expect(msgs.at(-2)).toEqual({ role: 'system', content: BI });
  expect(msgs.at(-1)).toEqual({ role: 'user', content: 'thoughts?' });
});

test('the answer is Markdown with raw HTML escaped', async () => {
  const s = setup([reply('**Bold** and <b>raw</b>')]);
  ask(s.db, s.env, s.threadId, 'q');
  await idle(s.db, s.threadId);
  const a = state(s).answer!;
  expect(a.content).toBe('**Bold** and <b>raw</b>');
  expect(a.html).toContain('<strong>Bold</strong>');
  expect(a.html).not.toContain('<b>raw</b>');
  expect(a.html).toContain('&lt;b&gt;raw&lt;/b&gt;');
});

// Legacy: "the chat routes are gone" asserted 404s for the old chat routes. There are no routes here; what remains is
// that no chat-style operation (post a message, regenerate, edit or delete a message) exists and an Ask adds two rows.
test('the chat operations are gone', async () => {
  const s = setup([reply('x')]);
  expect(Object.keys(actions).filter((k) => /message|regenerate|chat/i.test(k))).toEqual([]);
  ask(s.db, s.env, s.threadId, 'q');
  await idle(s.db, s.threadId);
  expect(threads.messages(s.db, s.threadId).length).toBe(2);
});

test('busy thread → 409, and the question typed is still saved', async () => {
  const s = setup([slow()]);
  ask(s.db, s.env, s.threadId, 'first');
  const e = refusal(() => ask(s.db, s.env, s.threadId, 'second'));
  expect([e.status, e.message]).toEqual([409, BUSY_TEXT]);
  expect(e.message).toBe('The co-author is still writing. Wait for it or press Stop.');
  expect(threads.messages(s.db, s.threadId).length).toBe(2);
  expect(threads.get(s.db, s.threadId)!.question).toBe('second');
  await idle(s.db, s.threadId);
});

test('an empty question → 400, nothing stored', () => {
  const s = setup([reply('x')]);
  const e = refusal(() => ask(s.db, s.env, s.threadId, '   '));
  expect([e.status, e.message]).toEqual([400, 'Write a question first.']);
  expect(threads.messages(s.db, s.threadId)).toEqual([]);
  // the box's text is kept even when the Ask is refused
  expect(threads.get(s.db, s.threadId)!.question).toBe('   ');
});

test('character without model → 400 with hint; the question is kept', () => {
  const s = setup([reply('x')], { configured: false });
  const e = refusal(() => ask(s.db, s.env, s.threadId, 'hello'));
  expect(e.status).toBe(400);
  expect(e.message).toBe('Set a connection and model for the writer first');
  expect(e.extra?.link).toEqual({ href: '/settings/writer', label: 'open the writer settings' });
  expect(threads.messages(s.db, s.threadId)).toEqual([]);
  expect(threads.get(s.db, s.threadId)!.question).toBe('hello');
});


test('a run uses the story writer override, then the global set after the override is turned off', async () => {
  const s = setup([reply('one'), reply('two')]);
  writerSettings.setOverride(s.db, s.storyId, true);
  const own = writerSettings.override(s.db, s.storyId)!;
  writerSettings.update(s.db, own.id, { model: 'override-model', prompt: 'OVERRIDE PROMPT' });
  ask(s.db, s.env, s.threadId, 'first');
  await idle(s.db, s.threadId);
  const first = sentBodies(s)[0]!;
  expect(first.model).toBe('override-model');
  expect(first.messages[0].content).toContain('OVERRIDE PROMPT');
  writerSettings.setOverride(s.db, s.storyId, false);
  writerSettings.update(s.db, writerSettings.global(s.db).id, { model: 'global-model', prompt: 'GLOBAL PROMPT' });
  ask(s.db, s.env, s.threadId, 'second');
  await idle(s.db, s.threadId);
  const second = sentBodies(s)[1]!;
  expect(second.model).toBe('global-model');
  expect(second.messages[0].content).toContain('GLOBAL PROMPT');
});

test('an overridden writer without a model links to the story writer page', () => {
  const s = setup([reply('x')]);
  writerSettings.setOverride(s.db, s.storyId, true);
  writerSettings.update(s.db, writerSettings.override(s.db, s.storyId)!.id, { model: null });
  const e = refusal(() => ask(s.db, s.env, s.threadId, 'hello'));
  expect(e.message).toBe('Set a connection and model for the writer first');
  expect(e.extra?.link).toEqual({ href: `/stories/${s.storyId}/writer`, label: "open this story's writer settings" });
});

test('Ask without a question field uses the saved question', async () => {
  const s = setup([reply('ok')]);
  threads.setQuestion(s.db, s.threadId, 'saved earlier');
  ask(s.db, s.env, s.threadId, undefined);
  await idle(s.db, s.threadId);
  expect(sentBodies(s)[0]!.messages.at(-1)).toEqual({ role: 'user', content: 'saved earlier' });
});

test('meter warns near the context limit', () => {
  const s = setup([reply('x')], { contextLength: 100 });
  writerSettings.update(s.db, writerSettings.global(s.db).id, { prompt: '' });
  stories.update(s.db, OWNER, s.storyId, { notes: 'x'.repeat(400) });
  const over = state(s).meter;
  expect(over.level).toBe('over');
  expect(over.limit).toBe(100);
  expect(over.estimate).toBeGreaterThan(85);
  stories.update(s.db, OWNER, s.storyId, { notes: '' });
  expect(state(s).meter.level).toBe('ok');
});

test('a failed answer keeps its error on the generation, marked failed', async () => {
  const s = setup([{ status: 500, text: 'boom' }]);
  ask(s.db, s.env, s.threadId, 'q');
  await idle(s.db, s.threadId);
  const g = state(s).answer!.generation!;
  expect(g.status).toBe('error');
  expect(g.live).toBe(false);
  expect(g.error).toContain('mock');
});

test('reasoning token count only when reported', async () => {
  const s = setup([reply('Answer', 'pondering')]);
  ask(s.db, s.env, s.threadId, 'q');
  await idle(s.db, s.threadId);
  const [, assistant] = threads.messages(s.db, s.threadId);
  expect(state(s).answer!.reasoning).toBe('pondering');
  expect(state(s).answer!.reasoningTokens).toBeNull();
  s.db.query('UPDATE messages SET usage_json = ? WHERE id = ?').run(JSON.stringify({ promptTokens: 5, completionTokens: 2, reasoningTokens: 42 }), assistant!.id);
  expect(state(s).answer!.reasoningTokens).toBe(42);
});

test('a page loaded while an answer streams reconnects to it and shows Stop', async () => {
  const s = setup([slow()]);
  const { generationId } = ask(s.db, s.env, s.threadId, 'q');
  const g = state(s).answer!.generation!;
  expect(g.id).toBe(generationId);
  expect(g.live).toBe(true);
  await idle(s.db, s.threadId);
  expect(state(s).answer!.generation!.live).toBe(false);
});

test('meter levels: ok, warn from 70 %, over from 85 %; no limit is none', () => {
  const s = setup([reply('x')], { contextLength: 1000 });
  const base = state(s).meter.estimate;
  // each 4 characters of notes add about one token
  stories.update(s.db, OWNER, s.storyId, { notes: 'x'.repeat((750 - base) * 4) });
  expect(state(s).meter.level).toBe('warn');
  stories.update(s.db, OWNER, s.storyId, { notes: 'x'.repeat((900 - base) * 4) });
  expect(state(s).meter.level).toBe('over');
  stories.update(s.db, OWNER, s.storyId, { notes: '' });
  expect(state(s).meter.level).toBe('ok');
  const none = setup([reply('x')]);
  const m = state(none).meter;
  expect(m.limit).toBeNull();
  expect(m.level).toBe('none');
  expect(m.estimate).toBeGreaterThan(0);
});

// ---------- Use as guide ----------

const LIST_ANSWER = '## Options\n\n- the inn burns\n- the guard looks away\n\n1. first\n2. second';

test('Use as guide shows only on a finished answer with text', async () => {
  const s = setup([reply(LIST_ANSWER)]);
  expect(state(s).answer).toBeNull();
  ask(s.db, s.env, s.threadId, 'q');
  await idle(s.db, s.threadId);
  const a = state(s).answer!;
  expect(a.generation!.live).toBe(false);
  expect(a.content.trim()).not.toBe('');
  const blank = setup([reply('   ')]);
  ask(blank.db, blank.env, blank.threadId, 'q');
  await idle(blank.db, blank.threadId);
  expect(state(blank).answer!.content.trim()).toBe('');
  const e = refusal(() => guideFromAnswer(blank.db, blank.threadId, undefined));
  expect([e.status, e.message]).toEqual([400, 'There is no answer to copy yet.']);
});

test('Use as guide fills an empty guide with the raw answer and returns the saved guide', async () => {
  const s = setup([reply(LIST_ANSWER, 'SECRET-REASONING')]);
  ask(s.db, s.env, s.threadId, 'q');
  await idle(s.db, s.threadId);
  const { guide } = guideFromAnswer(s.db, s.threadId, undefined);
  expect(guide).toBe(LIST_ANSWER);
  expect(threads.get(s.db, s.threadId)!.guide).toBe(LIST_ANSWER);
  expect(guide).not.toContain('SECRET-REASONING');
  expect(threads.messages(s.db, s.threadId).at(-1)!.content).toBe(LIST_ANSWER);
});

test('Use as guide appends after a non-empty guide with a blank line, every time, never replacing', async () => {
  const s = setup([reply(LIST_ANSWER, 'SECRET-REASONING')]);
  ask(s.db, s.env, s.threadId, 'q');
  await idle(s.db, s.threadId);
  s.db.query('UPDATE threads SET guide = ? WHERE id = ?').run('My own plan', s.threadId);
  guideFromAnswer(s.db, s.threadId, undefined);
  expect(threads.get(s.db, s.threadId)!.guide).toBe('My own plan\n\n' + LIST_ANSWER);
  guideFromAnswer(s.db, s.threadId, undefined);
  expect(threads.get(s.db, s.threadId)!.guide).toBe('My own plan\n\n' + LIST_ANSWER + '\n\n' + LIST_ANSWER);
  expect(threads.get(s.db, s.threadId)!.guide).not.toContain('SECRET-REASONING');
  // a guide ending in one newline gets one more; one ending in a blank line gets none
  expect(guideFromAnswer(s.db, s.threadId, 'A\n').guide).toBe('A\n\n' + LIST_ANSWER);
  expect(guideFromAnswer(s.db, s.threadId, 'B\n\n').guide).toBe('B\n\n' + LIST_ANSWER);
});

test('Use as guide keeps text typed in the guide box that has not autosaved yet', async () => {
  const s = setup([reply('Answer')]);
  ask(s.db, s.env, s.threadId, 'q');
  await idle(s.db, s.threadId);
  guideFromAnswer(s.db, s.threadId, 'typed just now');
  expect(threads.get(s.db, s.threadId)!.guide).toBe('typed just now\n\nAnswer');
});

// ---------- Use as draft ----------

test('Use as draft makes the answer the next draft version, selected, with no model run; earlier versions stay', async () => {
  const s = setup([reply('First draft.'), reply(LIST_ANSWER, 'SECRET-REASONING')]);
  generate(s.db, s.env, s.threadId, 'the guide');
  await idle(s.db, s.threadId);
  ask(s.db, s.env, s.threadId, 'q');
  await idle(s.db, s.threadId);
  const runs = () => (s.db.query('SELECT COUNT(*) AS n FROM generations').get() as { n: number }).n;
  const before = runs();

  const { draftId } = draftFromAnswer(s.db, s.threadId);

  expect(runs()).toBe(before);
  const list = drafts.list(s.db, s.threadId);
  expect(list.map((d) => [d.version, d.generated_text, d.edited_text])).toEqual([
    [1, 'First draft.', null],
    [2, LIST_ANSWER, null],
  ]);
  expect(list[1]!.id).toBe(draftId);
  expect(list[1]!.guide_snapshot).toBe('the guide');
  expect(list[1]!.reasoning).toBe('');
  expect(threads.get(s.db, s.threadId)!.selected_draft_id).toBe(draftId);
  const shown = state(s).draft!;
  expect([shown.id, shown.version, shown.text, shown.generation]).toEqual([draftId, 2, LIST_ANSWER, null]);
  // it is a draft like any other: it can be accepted as the chapter
  accept(s.db, draftId, undefined, undefined);
  expect(chapters.list(s.db, s.storyId).at(-1)!.body).toBe(LIST_ANSWER);
});

test('Use as draft is refused with no answer, for a blank one, while the answer streams, while a draft is written, and once accepted', async () => {
  const none = setup([reply('x')]);
  const r1 = refusal(() => draftFromAnswer(none.db, none.threadId));
  expect([r1.status, r1.message]).toEqual([400, 'There is no answer to copy yet.']);

  const blank = setup([reply('   ')]);
  ask(blank.db, blank.env, blank.threadId, 'q');
  await idle(blank.db, blank.threadId);
  expect(refusal(() => draftFromAnswer(blank.db, blank.threadId)).status).toBe(400);

  const streaming = setup([slow('slow', 400)]);
  ask(streaming.db, streaming.env, streaming.threadId, 'q');
  const r2 = refusal(() => draftFromAnswer(streaming.db, streaming.threadId));
  expect(r2.status).toBe(409);
  expect(r2.message).toContain('still writing');
  await idle(streaming.db, streaming.threadId);

  const writing = setup([reply('Answer'), slow('slow draft', 400)]);
  ask(writing.db, writing.env, writing.threadId, 'q');
  await idle(writing.db, writing.threadId);
  generate(writing.db, writing.env, writing.threadId, 'g');
  expect(refusal(() => draftFromAnswer(writing.db, writing.threadId)).status).toBe(409);
  await idle(writing.db, writing.threadId);
  expect(drafts.list(writing.db, writing.threadId)).toHaveLength(1);

  const done = setup([reply('Answer')]);
  ask(done.db, done.env, done.threadId, 'q');
  await idle(done.db, done.threadId);
  done.db.query("UPDATE threads SET archived_at = datetime('now') WHERE id = ?").run(done.threadId);
  const r3 = refusal(() => draftFromAnswer(done.db, done.threadId));
  expect(r3.status).toBe(409);
  expect(r3.message).toContain('already accepted');
  expect(drafts.list(done.db, done.threadId)).toHaveLength(0);
  expect(refusal(() => draftFromAnswer(done.db, 9999)).status).toBe(404);
});

test('Use as guide is refused for an archived thread, with no answer, and while the answer streams', async () => {
  const none = setup([reply('x')]);
  const r1 = refusal(() => guideFromAnswer(none.db, none.threadId, undefined));
  expect([r1.status, r1.message]).toEqual([400, 'There is no answer to copy yet.']);
  expect(threads.get(none.db, none.threadId)!.guide).toBe('');

  const streaming = setup([slow('slow', 400)]);
  ask(streaming.db, streaming.env, streaming.threadId, 'q');
  const r2 = refusal(() => guideFromAnswer(streaming.db, streaming.threadId, undefined));
  expect(r2.status).toBe(409);
  expect(r2.message).toContain('still writing');
  await idle(streaming.db, streaming.threadId);

  const done = setup([reply('Answer')]);
  ask(done.db, done.env, done.threadId, 'q');
  await idle(done.db, done.threadId);
  done.db.query("UPDATE threads SET archived_at = datetime('now') WHERE id = ?").run(done.threadId);
  const r3 = refusal(() => guideFromAnswer(done.db, done.threadId, undefined));
  expect(r3.status).toBe(409);
  expect(r3.message).toContain('already accepted');
  expect(threads.get(done.db, done.threadId)!.guide).toBe('');
  expect(refusal(() => guideFromAnswer(done.db, 9999, undefined)).status).toBe(404);
});

// ---------- guide and drafts (ported from legacy/test/drafts.test.ts) ----------

test('generate creates v1 and request ends with the filled template', async () => {
  const s = setup([reply('Chapter text', 'thinking')]);
  const { draftId, generationId } = generate(s.db, s.env, s.threadId, 'Mara finds the key');
  expect(getGeneration(s.db, generationId)!.target_id).toBe(draftId);
  expect(state(s).draft!.generation!.live).toBe(true);
  await idle(s.db, s.threadId);
  const list = drafts.list(s.db, s.threadId);
  expect(list.length).toBe(1);
  expect(list[0]!.id).toBe(draftId);
  expect(list[0]!.version).toBe(1);
  expect(list[0]!.generated_text).toBe('Chapter text');
  expect(list[0]!.reasoning).toBe('thinking');
  expect(list[0]!.guide_snapshot).toBe('Mara finds the key');
  expect(threads.get(s.db, s.threadId)!.selected_draft_id).toBe(list[0]!.id);
  expect(threads.get(s.db, s.threadId)!.guide).toBe('Mara finds the key');
  expect(lastUser(s)).toEqual({ role: 'user', content: 'Write chapter 1. Guide: Mara finds the key' });
  const d = state(s).draft!;
  expect([d.version, d.versions.length, d.text]).toEqual([1, 1, 'Chapter text']);
});

test('regenerate creates v2 and keeps v1', async () => {
  const s = setup([reply('First'), reply('Second')]);
  generate(s.db, s.env, s.threadId, 'g1');
  await idle(s.db, s.threadId);
  generate(s.db, s.env, s.threadId, 'g2');
  expect(state(s).draft!.version).toBe(2);
  await idle(s.db, s.threadId);
  const list = drafts.list(s.db, s.threadId);
  expect(list.map((d) => [d.version, d.generated_text, d.guide_snapshot])).toEqual([
    [1, 'First', 'g1'],
    [2, 'Second', 'g2'],
  ]);
  let d = state(s).draft!;
  expect([d.version, d.versions.length]).toEqual([2, 2]);
  expect(d.guideSnapshot).toBe(state(s).thread.guide);
  selectDraft(s.db, s.threadId, list[0]!.id);
  d = state(s).draft!;
  expect([d.version, d.versions.length, d.text]).toEqual([1, 2, 'First']);
  expect(d.versions).toEqual(list.map((x) => ({ id: x.id, version: x.version })));
  // "guide changed since this version"
  expect(d.guideSnapshot).not.toBe(state(s).thread.guide);
});

test('guide autosave stores the guide', () => {
  const s = setup([reply('x')]);
  setGuide(s.db, s.threadId, 'new guide');
  expect(threads.get(s.db, s.threadId)!.guide).toBe('new guide');
  expect(refusal(() => setGuide(s.db, 9999, 'x')).status).toBe(404);
});

test('edit writes edited_text and never touches generated_text; revert clears it', async () => {
  const s = setup([reply('Original')]);
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  const d = drafts.list(s.db, s.threadId)[0]!;
  saveDraftEdit(s.db, d.id, 'My version');
  let row = drafts.get(s.db, d.id)!;
  expect(row.generated_text).toBe('Original');
  expect(row.edited_text).toBe('My version');
  expect(state(s).draft!.text).toBe('My version');
  expect(state(s).draft!.edited).toBe(true);
  revertDraft(s.db, d.id);
  expect(state(s).draft!.text).toBe('Original');
  expect(state(s).draft!.edited).toBe(false);
  row = drafts.get(s.db, d.id)!;
  expect(row.edited_text).toBeNull();
  expect(row.generated_text).toBe('Original');
});

test('accept uses edited text, archives thread, opens new one, chapter number advances', async () => {
  const s = setup([reply('Generated body')]);
  chapters.add(s.db, s.storyId, 'Earlier', 'imported');
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  const d = drafts.list(s.db, s.threadId)[0]!;
  steps.record(s.db, d.id, 'edit', '# Edited chapter\n\nHand text');
  expect(chapterNumber(s.db, s.storyId)).toBe(2);
  const out = accept(s.db, d.id, undefined);
  const list = chapters.list(s.db, s.storyId);
  expect(out).toEqual({ chapterId: list[1]!.id, position: 2 });
  expect(list.length).toBe(2);
  expect(list[1]!.body).toBe('# Edited chapter\n\nHand text');
  expect(list[1]!.origin).toBe('generated');
  expect(chapterNumber(s.db, s.storyId)).toBe(3);
  const old = threads.get(s.db, s.threadId)!;
  expect(old.archived_at).not.toBeNull();
  expect(old.chapter_id).toBe(list[1]!.id);
  const fresh = threads.active(s.db, s.storyId);
  expect(fresh.id).not.toBe(s.threadId);
  expect(fresh.guide).toBe('');
  expect(fresh.question).toBe('');
  expect(fresh.selected_draft_id).toBeNull();
  expect(drafts.get(s.db, d.id)!.generated_text).toBe('Generated body');
});

test('accept falls back to generated text when not edited', async () => {
  const s = setup([reply('Plain generated')]);
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  const out = acceptDraft(s.db, drafts.list(s.db, s.threadId)[0]!.id);
  expect(chapters.get(s.db, out.chapterId)!.body).toBe('Plain generated');
  expect(threads.active(s.db, s.storyId).id).toBe(out.newThreadId);
});

test('accept refuses unfinished or errored draft, and an empty one', async () => {
  const s = setup([{ status: 500, json: { error: { message: 'boom' } } }, reply('ok'), reply('   ')]);
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  const bad = drafts.list(s.db, s.threadId)[0]!;
  expect(() => acceptDraft(s.db, bad.id)).toThrow(DraftError);
  expect(refusal(() => accept(s.db, bad.id, undefined)).status).toBe(409);

  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  const blank = drafts.list(s.db, s.threadId)[2]!;
  expect(() => acceptDraft(s.db, blank.id)).toThrow('empty');
  // a draft whose generation is still running
  const running = drafts.create(s.db, s.threadId, 'g');
  expect(() => acceptDraft(s.db, running.id)).toThrow(DraftError);
  expect(chapters.list(s.db, s.storyId).length).toBe(0);
  expect(threads.get(s.db, s.threadId)!.archived_at).toBeNull();
});

test('brainstorm after selecting v1 sends v1 as current draft', async () => {
  const s = setup([reply('Draft one'), reply('Draft two'), reply('ok')]);
  generate(s.db, s.env, s.threadId, 'g1');
  await idle(s.db, s.threadId);
  generate(s.db, s.env, s.threadId, 'g2');
  await idle(s.db, s.threadId);
  const [v1] = drafts.list(s.db, s.threadId);
  selectDraft(s.db, s.threadId, v1!.id);
  ask(s.db, s.env, s.threadId, 'thoughts?');
  await idle(s.db, s.threadId);
  const sent = (sentBodies(s).at(-1) as { messages: { content: string }[] }).messages.map((m) => m.content);
  expect(sent).toContain('[Current draft of Chapter 1]\n\nDraft one');
  expect(sent.join('\n')).not.toContain('Draft two');
});

test('generate with an empty template is 400', () => {
  const s = setup([reply('x')], { template: '  ' });
  const e = refusal(() => generate(s.db, s.env, s.threadId, 'g'));
  expect(e.status).toBe(400);
  expect(e.message).toBe('The generate instruction is empty; set it in story settings');
  expect(drafts.list(s.db, s.threadId).length).toBe(0);
});

test('generate on a busy thread is 409 and creates no draft', async () => {
  const s = setup([slow()]);
  generate(s.db, s.env, s.threadId, 'g');
  const e = refusal(() => generate(s.db, s.env, s.threadId, 'g'));
  expect(e.status).toBe(409);
  expect(e.message).toContain('still writing');
  expect(drafts.list(s.db, s.threadId).length).toBe(1);
  await idle(s.db, s.threadId);
});

test('an archived thread rejects Ask, question saves and generate with 409', async () => {
  const s = setup([reply('Body')]);
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  acceptDraft(s.db, drafts.list(s.db, s.threadId)[0]!.id);
  for (const call of [() => ask(s.db, s.env, s.threadId, 'hello'), () => generate(s.db, s.env, s.threadId, 'again'), () => setQuestion(s.db, s.threadId, 'late'), () => setGuide(s.db, s.threadId, 'late')]) {
    const e = refusal(call);
    expect([e.status, e.message]).toEqual([409, 'This chapter was already accepted; reload the page']);
  }
  expect(ACCEPTED_TEXT).toBe('This chapter was already accepted; reload the page');
  expect(threads.get(s.db, s.threadId)!.question).toBe('');
  expect(threads.messages(s.db, s.threadId).length).toBe(0);
  expect(drafts.list(s.db, s.threadId).length).toBe(1);
});

test('Accept carries the draft box text and saves it as the hand edit before making the chapter', async () => {
  const s = setup([reply('Generated')]);
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  const d = drafts.list(s.db, s.threadId)[0]!;
  accept(s.db, d.id, 'Generated, corrected a moment ago');
  expect(chapters.list(s.db, s.storyId)[0]!.body).toBe('Generated, corrected a moment ago');
  const row = drafts.get(s.db, d.id)!;
  expect(row.edited_text).toBe('Generated, corrected a moment ago');
  expect(row.generated_text).toBe('Generated');
});

test('Accept with unchanged box text does not mark the draft edited', async () => {
  const s = setup([reply('Same')]);
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  const d = drafts.list(s.db, s.threadId)[0]!;
  accept(s.db, d.id, 'Same');
  expect(drafts.get(s.db, d.id)!.edited_text).toBeNull();
  expect(chapters.list(s.db, s.storyId)[0]!.body).toBe('Same');
});

test('edit and revert are refused with 409 on an accepted thread', async () => {
  const s = setup([reply('Body')]);
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  const d = drafts.list(s.db, s.threadId)[0]!;
  acceptDraft(s.db, d.id);
  const edit = refusal(() => saveDraftEdit(s.db, d.id, 'late'));
  expect([edit.status, edit.message]).toEqual([409, 'This chapter was already accepted; reload the page']);
  expect(refusal(() => revertDraft(s.db, d.id)).status).toBe(409);
  expect(refusal(() => selectDraft(s.db, s.threadId, d.id)).status).toBe(409);
  expect(drafts.get(s.db, d.id)!.edited_text).toBeNull();
});

test('edit and revert are refused with 409 while the thread is busy', async () => {
  const s = setup([reply('Body'), slow('slow', 400)]);
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  const d = drafts.list(s.db, s.threadId)[0]!;
  steps.record(s.db, d.id, 'edit', 'mine');
  generate(s.db, s.env, s.threadId, 'g2');
  expect(isThreadBusy(s.db, s.threadId)).toBe(true);
  const edit = refusal(() => saveDraftEdit(s.db, d.id, 'during'));
  expect(edit.status).toBe(409);
  expect(edit.message).toContain('still writing');
  expect(refusal(() => revertDraft(s.db, d.id)).status).toBe(409);
  expect(drafts.get(s.db, d.id)!.edited_text).toBe('mine');
  await idle(s.db, s.threadId);
});

test('a stopped draft with text can be accepted; the card knows it is incomplete', async () => {
  const s = setup([{ stream: [chunk({ content: 'Half a chapter' }), { delayMs: 5000 }, chunk({ content: ' never' }, 'stop'), '[DONE]'] }]);
  const { draftId, generationId } = generate(s.db, s.env, s.threadId, 'g');
  const statusOf = () => getGeneration(s.db, generationId)!.status;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && statusOf() === 'pending') await Bun.sleep(10);
  await Bun.sleep(100); // let the first chunk arrive before stopping
  abortGeneration(s.db, generationId);
  await idle(s.db, s.threadId);
  expect(drafts.get(s.db, draftId)!.generated_text).toBe('Half a chapter');
  expect(state(s).draft!.generation!.status).toBe('aborted');
  expect(accept(s.db, draftId, undefined).position).toBe(1);
  expect(chapters.list(s.db, s.storyId)[0]!.body).toBe('Half a chapter');
});

test('an errored draft with only hand-edited text can be accepted; an empty one cannot', async () => {
  const s = setup([{ status: 500, json: { error: { message: 'boom' } } }]);
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  const d = drafts.list(s.db, s.threadId)[0]!;
  expect(() => acceptDraft(s.db, d.id)).toThrow('empty');
  expect(state(s).draft!.generation!.status).toBe('error');
  expect(accept(s.db, d.id, 'Written by hand').chapterId).toBeGreaterThan(0);
  expect(chapters.list(s.db, s.storyId)[0]!.body).toBe('Written by hand');
});

test('the empty-template error links to story settings', () => {
  const s = setup([reply('x')], { template: '' });
  const e = refusal(() => generate(s.db, s.env, s.threadId, 'g'));
  expect(e.extra?.link).toEqual({ href: `/stories/${s.storyId}/settings#story-template`, label: 'open story settings' });
});

// Legacy: "generate error retargets to #guide-error". Which slot shows the error is the page's choice now; what remains
// is that the template error is a 400 the caller can show and a missing thread is a 404.
test('generate errors are user errors the caller shows in the guide block', () => {
  const s = setup([reply('x')], { template: '' });
  expect(refusal(() => generate(s.db, s.env, s.threadId, 'g')).status).toBe(400);
  const missing = refusal(() => generate(s.db, s.env, 9999, 'g'));
  expect([missing.status, missing.message]).toEqual([404, 'Thread not found']);
});

// Legacy: "the draft card's Regenerate sends from=draft, and its errors retarget to #draft-error". The from=draft
// switch is the page's; generate itself refuses the same way for either button.
test('Regenerate refuses like Generate: empty template 400, busy thread 409', async () => {
  const s = setup([reply('x')]);
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  stories.update(s.db, OWNER, s.storyId, { generate_template: '' });
  expect(refusal(() => generate(s.db, s.env, s.threadId, 'g')).status).toBe(400);
  const busy = setup([{ stream: [{ delayMs: 400 }, chunk({ content: 'slow' }, 'stop'), '[DONE]'] }]);
  generate(busy.db, busy.env, busy.threadId, 'g');
  const e = refusal(() => generate(busy.db, busy.env, busy.threadId, 'g'));
  expect([e.status, e.message]).toEqual([409, BUSY_TEXT]);
  await idle(busy.db, busy.threadId);
});

test('draft accept error is a 409 naming the problem', async () => {
  const s = setup([{ status: 500, json: { error: { message: 'boom' } } }]);
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  const d = drafts.list(s.db, s.threadId)[0]!;
  const e = refusal(() => accept(s.db, d.id, undefined));
  expect(e.status).toBe(409);
  expect(e.message).toContain('empty');
  expect(refusal(() => accept(s.db, 99999, undefined)).status).toBe(404);
});

test('accept returns the chapter position for the toast', async () => {
  const s = setup([reply('Body')]);
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  const d = drafts.list(s.db, s.threadId)[0]!;
  const out = accept(s.db, d.id, 'Body');
  expect(out.position).toBe(1);
  expect(chapters.get(s.db, out.chapterId)!.position).toBe(1);
});

test('generate streams for the Generate button, which shows Stop while streaming', async () => {
  const s = setup([slow()]);
  expect(state(s).draft).toBeNull();
  const { generationId } = generate(s.db, s.env, s.threadId, 'g');
  // a page loaded mid-stream shows the same Stop next to Generate
  expect(state(s).draft!.generation).toMatchObject({ id: generationId, live: true });
  await idle(s.db, s.threadId);
  expect(state(s).draft!.generation).toMatchObject({ id: generationId, live: false, status: 'done' });
});

test('a finished draft card has its version, edit flag and model; a failed one is marked', async () => {
  const s = setup([reply('Body'), { status: 500, json: { error: { message: 'boom' } } }]);
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  const d = drafts.list(s.db, s.threadId)[0]!;
  steps.record(s.db, d.id, 'edit', 'Body, edited');
  let card = state(s).draft!;
  expect([card.id, card.version, card.versions.length, card.edited, card.model]).toEqual([d.id, 1, 1, true, 'mock-model']);
  expect(card.generation!.status).toBe('done');
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  card = state(s).draft!;
  expect([card.version, card.versions.length]).toEqual([2, 2]);
  expect(card.generation!.status).toBe('error');
  expect(card.generation!.error).toContain('boom');
});

test('the draft read view renders Markdown with raw HTML escaped; the text stays raw for the editor', async () => {
  const s = setup([reply('# The Lighthouse\n\nShe *never* looked back.\n\n<script>alert(1)</script>\n\n## Part two\n\nMore.')]);
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  const d = state(s).draft!;
  expect(d.html).toContain('<h1>The Lighthouse</h1>');
  expect(d.html).toContain('<h2>Part two</h2>');
  expect(d.html).toContain('<em>never</em>');
  expect(d.html).not.toContain('<script>');
  expect(d.html).toContain('&lt;script&gt;');
  expect(d.text).toContain('<script>alert(1)</script>');
});

test('a saved hand edit is what the read view renders, and the edited flag is set', async () => {
  const s = setup([reply('Generated')]);
  generate(s.db, s.env, s.threadId, 'g');
  await idle(s.db, s.threadId);
  const d = drafts.list(s.db, s.threadId)[0]!;
  saveDraftEdit(s.db, d.id, 'Now **bold** <b>raw</b>');
  const card = state(s).draft!;
  expect(card.html).toContain('<strong>bold</strong>');
  expect(card.html).toContain('&lt;b&gt;raw&lt;/b&gt;');
  expect(card.edited).toBe(true);
  const missing = refusal(() => saveDraftEdit(s.db, 99999, 'x'));
  expect([missing.status, missing.message]).toEqual([404, 'Draft not found']);
});

// ---------- workbench state ----------

test('workbenchState is null for a missing story or another owner', () => {
  const s = setup([reply('x')]);
  expect(workbenchState(s.db, OWNER, 9999)).toBeNull();
  expect(workbenchState(s.db, OWNER + 1, s.storyId)).toBeNull();
  const st = state(s);
  expect(st.story.id).toBe(s.storyId);
  expect(st.chapterNumber).toBe(1);
  expect(st.templateLacksGuide).toBe(false);
});

test('selectDraft refuses a draft of another thread, a missing draft and a missing thread', () => {
  const s = setup([reply('x')]);
  const otherStory = stories.create(s.db, OWNER, { title: 'U', newCharacters: ['M'] });
  const d = drafts.create(s.db, threads.active(s.db, otherStory).id, 'g');
  const e = refusal(() => selectDraft(s.db, s.threadId, d.id));
  expect([e.status, e.message]).toEqual([404, 'Draft not found']);
  expect(refusal(() => selectDraft(s.db, s.threadId, 99999)).status).toBe(404);
  expect(refusal(() => selectDraft(s.db, 9999, d.id)).status).toBe(404);
  expect(threads.get(s.db, s.threadId)!.selected_draft_id).toBeNull();
});


// --- busy refusals name who is busy (final review I3) and reworks have no brainstorm (S6) ---------------------------

/** A finished draft (with a done draft generation) in the story's active thread. */
function finishedDraft(s: S, text = 'The keeper lit the lamp.'): number {
  const d = drafts.create(s.db, s.threadId, 'g');
  s.db.query('UPDATE drafts SET generated_text = ? WHERE id = ?').run(text, d.id);
  s.db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES ('draft', ?, ?, 'done', '{}')").run(s.threadId, d.id);
  return d.id;
}

/** Marks a run of the given kind live on the thread, its target belonging to the draft; returns the generation id. */
function liveRun(s: S, kind: 'check' | 'rewrite' | 'draft', draftId: number): number {
  const step = steps.latest(s.db, draftId);
  const target =
    kind === 'check'
      ? Number(s.db.query('INSERT INTO checks (draft_id, step_id) VALUES (?, ?)').run(draftId, step.id).lastInsertRowid)
      : kind === 'rewrite'
        ? Number(s.db.query("INSERT INTO rewrites (draft_id, step_id, from_par, to_par, original, instruction) VALUES (?, ?, 1, 1, 'x', '')").run(draftId, step.id).lastInsertRowid)
        : draftId;
  return Number(s.db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES (?, ?, ?, 'streaming', '{}')").run(kind, s.threadId, target).lastInsertRowid);
}

/** The refusal of every workbench action that needs an idle thread, as [status, message, link]. */
function busyRefusals(s: S, draftId: number) {
  const pick = (e: UserError) => [e.status, e.message, e.extra?.link ?? null];
  return [
    pick(refusal(() => ask(s.db, s.env, s.threadId, 'q'))),
    pick(refusal(() => generate(s.db, s.env, s.threadId, 'g'))),
    pick(refusal(() => accept(s.db, draftId, undefined))),
    pick(refusal(() => saveDraftEdit(s.db, draftId, 'typed'))),
    pick(refusal(() => revertDraft(s.db, draftId))),
  ];
}

test('a running check refuses workbench actions with the editor sentence and a link to its review', () => {
  const s = setup([reply('x')]);
  const draftId = finishedDraft(s);
  liveRun(s, 'check', draftId);
  const link = { href: `/review/${draftId}`, label: 'open the review' };
  for (const r of busyRefusals(s, draftId)) expect(r).toEqual([409, EDITOR_BUSY_TEXT, link]);
});

test('a running rewrite refuses with the co-author sentence and a link to its review; a draft run without a link', () => {
  const s = setup([reply('x')]);
  // the rewrite runs on version 1 (its review screen); the workbench shows version 2
  const rewritten = finishedDraft(s);
  const draftId = finishedDraft(s);
  const gen = liveRun(s, 'rewrite', rewritten);
  const link = { href: `/review/${rewritten}`, label: 'open the review' };
  for (const r of busyRefusals(s, draftId)) expect(r).toEqual([409, BUSY_TEXT, link]);
  s.db.query("UPDATE generations SET status = 'aborted' WHERE id = ?").run(gen);
  s.db.query("UPDATE rewrites SET state = 'discarded'").run();
  const other = finishedDraft(s);
  liveRun(s, 'draft', other);
  for (const r of busyRefusals(s, draftId)) expect(r).toEqual([409, BUSY_TEXT, null]);
});

test('BusyError carries the kind: toUserError picks the sentence and the review link', () => {
  expect(toUserError(new BusyError(1, 'check', 7))).toMatchObject({ status: 409, message: EDITOR_BUSY_TEXT, extra: { link: { href: '/review/7', label: 'open the review' } } });
  expect(toUserError(new BusyError(1, 'rewrite', 7))).toMatchObject({ status: 409, message: BUSY_TEXT, extra: { link: { href: '/review/7', label: 'open the review' } } });
  const plain = toUserError(new BusyError(1, 'brainstorm', null))!;
  expect([plain.message, plain.extra?.link]).toEqual([BUSY_TEXT, undefined]);
});

test('a live story-scoped run refuses another with its own sentence and a link to its screen', () => {
  expect(toUserError(new StoryBusyError(5, 'notes'))).toMatchObject({
    status: 409,
    message: NOTES_BUSY_TEXT,
    extra: { link: { href: '/stories/5/notes', label: 'open the notes' } },
  });
  expect(toUserError(new StoryBusyError(5, 'plan'))).toMatchObject({
    status: 409,
    message: PLAN_BUSY_TEXT,
    extra: { link: { href: '/stories/5/plan', label: 'open the plan' } },
  });
});

test('a rework thread has no brainstorm or guide: its workbench actions refuse', () => {
  const s = setup([reply('x')]);
  const chapter = chapters.add(s.db, s.storyId, 'Chapter one.', 'generated');
  const reworkId = Number(s.db.query("INSERT INTO threads (story_id, kind, chapter_id) VALUES (?, 'rework', ?)").run(s.storyId, chapter.id).lastInsertRowid);
  const d = drafts.create(s.db, reworkId, '');
  const text = 'This is a rework; it has no brainstorm or guide.';
  const pick = (e: UserError) => [e.status, e.message];
  expect(pick(refusal(() => generate(s.db, s.env, reworkId, 'g')))).toEqual([409, text]);
  expect(pick(refusal(() => ask(s.db, s.env, reworkId, 'q')))).toEqual([409, text]);
  expect(pick(refusal(() => setGuide(s.db, reworkId, 'g')))).toEqual([409, text]);
  expect(pick(refusal(() => setQuestion(s.db, reworkId, 'q')))).toEqual([409, text]);
  expect(pick(refusal(() => selectDraft(s.db, reworkId, d.id)))).toEqual([409, text]);
  expect(pick(refusal(() => guideFromAnswer(s.db, reworkId, undefined)))).toEqual([409, text]);
  expect(pick(refusal(() => draftFromAnswer(s.db, reworkId)))).toEqual([409, text]);
  const t = threads.get(s.db, reworkId)!;
  expect([t.question, t.guide]).toEqual(['', '']);
});


// --- whole-text writes carry the step they were based on (final review I2) ------------------------------------------

/** The base token of the draft's latest step ("<id>.<rev>"). */
const tokenOf = (s: S, draftId: number) => steps.token(s.db, draftId)!;

test('a hand edit based on a step that is no longer the latest is refused and the text stays', () => {
  const s = setup([reply('x')]);
  const draftId = finishedDraft(s, 'One.\n\nTwo.');
  steps.ensure(s.db, draftId);
  const base = tokenOf(s, draftId);
  steps.record(s.db, draftId, 'patch', 'One.\n\nTwo, patched.');
  const e = refusal(() => saveDraftEdit(s.db, draftId, 'One, typed.\n\nTwo.', base));
  expect([e.status, e.message]).toEqual([409, 'This text was changed elsewhere. Reload the page; your typing is still in the box.']);
  expect(drafts.get(s.db, draftId)!.edited_text).toBe('One.\n\nTwo, patched.');
  // no base at all (a client that sends none) is refused the same way
  expect(refusal(() => saveDraftEdit(s.db, draftId, 'One, typed.', null)).message).toBe(e.message);
});

test('a hand edit based on the latest step is saved and answers the new base', () => {
  const s = setup([reply('x')]);
  const draftId = finishedDraft(s, 'One.');
  steps.ensure(s.db, draftId);
  const r = saveDraftEdit(s.db, draftId, 'One, typed.', tokenOf(s, draftId));
  expect(r.base).toBe(tokenOf(s, draftId));
  expect(r.base).toBe(`${steps.latest(s.db, draftId).id}.0`);
  expect(drafts.get(s.db, draftId)!.edited_text).toBe('One, typed.');
});

test('one box: a run of five autosaves all pass, each sending the base the last one answered', () => {
  const s = setup([reply('x')]);
  const draftId = finishedDraft(s, 'One.');
  // the page saw no steps yet (an old draft): base "0"
  expect(workbenchState(s.db, OWNER, s.storyId)!.draft!.base).toBeNull();
  let base = '0';
  const seen: string[] = [];
  for (const text of ['One, t', 'One, ty', 'One, typ', 'One, type', 'One, typed.']) seen.push((base = saveDraftEdit(s.db, draftId, text, base).base));
  // every coalesced save moves the base on: the step id stays, its revision counts up
  expect(new Set(seen).size).toBe(5);
  expect(drafts.get(s.db, draftId)!.edited_text).toBe('One, typed.');
  expect(workbenchState(s.db, OWNER, s.storyId)!.draft!.base).toBe(base);
  // a step a check read is not overwritten: the next save adds a step, and still is not "elsewhere"
  s.db.query('INSERT INTO checks (draft_id, step_id) VALUES (?, ?)').run(draftId, steps.latest(s.db, draftId).id);
  base = saveDraftEdit(s.db, draftId, 'One, typed again.', base).base;
  expect(saveDraftEdit(s.db, draftId, 'One, typed again!', base).base).not.toBe(base);
  expect(drafts.get(s.db, draftId)!.edited_text).toBe('One, typed again!');
});

test('box A saves, box B opens on that young edit step and saves, box A saves again: refused, B\'s text kept', () => {
  const s = setup([reply('x')]);
  const draftId = finishedDraft(s, 'One.');
  steps.ensure(s.db, draftId);
  const a1 = saveDraftEdit(s.db, draftId, 'One, from A.', tokenOf(s, draftId)).base;
  const bOpened = tokenOf(s, draftId);
  expect(bOpened).toBe(a1);
  saveDraftEdit(s.db, draftId, 'One, from B.', bOpened);
  const e = refusal(() => saveDraftEdit(s.db, draftId, 'One, from A again.', a1));
  expect([e.status, e.message]).toEqual([409, 'This text was changed elsewhere. Reload the page; your typing is still in the box.']);
  expect(drafts.get(s.db, draftId)!.edited_text).toBe('One, from B.');
  expect(steps.latest(s.db, draftId).text).toBe('One, from B.');
});

test('two pages loaded on the same young edit step: the first writer wins, the second is refused', () => {
  const s = setup([reply('x')]);
  const draftId = finishedDraft(s, 'One.');
  steps.ensure(s.db, draftId);
  saveDraftEdit(s.db, draftId, 'One, edited.', tokenOf(s, draftId));
  const loaded = workbenchState(s.db, OWNER, s.storyId)!.draft!.base!;
  saveDraftEdit(s.db, draftId, 'One, first page.', loaded);
  expect(refusal(() => saveDraftEdit(s.db, draftId, 'One, second page.', loaded)).message).toBe('This text was changed elsewhere. Reload the page; your typing is still in the box.');
  expect(refusal(() => accept(s.db, draftId, 'One, second page.', loaded)).message).toBe('This text was changed elsewhere. Reload the page; your typing is still in the box.');
  expect(drafts.get(s.db, draftId)!.edited_text).toBe('One, first page.');
});

test('text equal to the current text is never "elsewhere" (a beacon that already landed)', () => {
  const s = setup([reply('x')]);
  const draftId = finishedDraft(s, 'One.');
  steps.ensure(s.db, draftId);
  const base = tokenOf(s, draftId);
  const r = saveDraftEdit(s.db, draftId, 'One, typed.', base);
  expect(saveDraftEdit(s.db, draftId, 'One, typed.', base).base).toBe(r.base);
});

test('Accept with typed text based on a stale step is refused: no chapter, the text stays', () => {
  const s = setup([reply('x')]);
  const draftId = finishedDraft(s, 'One.');
  steps.ensure(s.db, draftId);
  const base = tokenOf(s, draftId);
  steps.record(s.db, draftId, 'patch', 'One, patched.');
  const e = refusal(() => accept(s.db, draftId, 'One, typed.', base));
  expect([e.status, e.message]).toEqual([409, 'This text was changed elsewhere. Reload the page; your typing is still in the box.']);
  expect(chapters.list(s.db, s.storyId)).toEqual([]);
  expect(drafts.get(s.db, draftId)!.edited_text).toBe('One, patched.');
  const ok = accept(s.db, draftId, 'One, typed.', tokenOf(s, draftId));
  expect(chapters.get(s.db, ok.chapterId)!.body).toBe('One, typed.');
});
