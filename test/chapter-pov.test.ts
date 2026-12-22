import { afterEach, expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { cast, threadPov } from '../src/lib/server/cast/repo';
import { characters } from '../src/lib/server/characters/repo';
import { connections } from '../src/lib/server/connections/repo';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { ACCEPTED_TEXT, UserError } from '../src/lib/server/errors';
import { editorSettings, writerSettings } from '../src/lib/server/models/settings';
import { openRework } from '../src/lib/server/review/rework';
import { state as reviewState } from '../src/lib/server/review/actions';
import { startCheck } from '../src/lib/server/review/checks';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { accept, setPov, workbenchState } from '../src/lib/server/workbench/actions';
import { drafts } from '../src/lib/server/workbench/drafts';
import { getGeneration, subscribe } from '../src/lib/server/workbench/generations';
import { contextFor, meterFor, rewriteContextFor, threads } from '../src/lib/server/workbench/threads';
import { testDb } from './helpers/db';
import { startMockOpenAI } from './helpers/mock-openai';

const OWNER = LOCAL_OWNER_ID;
const ENV: Record<string, string | undefined> = {};
const MARA_POV = "## Point of view\nWrite from Mara's point of view: only what Mara perceives, thinks and knows.";
const BEN_POV = "## Point of view\nWrite from Ben's point of view: only what Ben perceives, thinks and knows.";
const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

/** A configured database: a connection and the writer on it (no request is made by the engine builders). */
function configuredDb(): { db: Database; connectionId: number } {
  const db = testDb();
  const connectionId = connections.save(db, { name: 'Mock', baseUrl: 'http://127.0.0.1:9/v1' });
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: connectionId, model: 'writer-model', prompt: 'You write as {{char}} for {{user}}.', context_length: 100000 });
  return { db, connectionId };
}

let titleN = 0;

/** A story with a cast (Mara first) and its active next thread. */
function makeStory(db: Database, names = ['Mara', 'Ben'], title = 'Story') {
  const storyId = stories.create(db, OWNER, { title: `${title} ${++titleN}`, newCharacters: names });
  const members = cast.list(db, storyId);
  return { storyId, members, mara: members.find((m) => m.name === 'Mara')!.characterId, ben: members.find((m) => m.name === 'Ben')!.characterId, thread: threads.active(db, storyId) };
}

/** The refusal a call throws, as its status and message. */
function refusal(fn: () => unknown): { status: number; message: string } {
  try {
    fn();
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return { status: e.status as number, message: e.message };
  }
  throw new Error('expected a UserError');
}

/** The system message of a built request. */
const systemOf = (messages: { role: string; content: string }[]): string => messages.find((m) => m.role === 'system')!.content;

test('threadPov: follows the story, the narrator, its member, and a member gone from the cast', () => {
  const { db } = configuredDb();
  const s = makeStory(db);
  const row = threads.get(db, s.thread.id)!;
  expect(threadPov(db, row)).toEqual({ mode: 'story', characterId: null, effectiveId: null });
  cast.setPov(db, s.storyId, s.mara);
  expect(threadPov(db, row)).toEqual({ mode: 'story', characterId: null, effectiveId: s.mara });
  expect(threadPov(db, { ...row, pov_mode: 'narrator', pov_character_id: null })).toEqual({ mode: 'narrator', characterId: null, effectiveId: null });
  expect(threadPov(db, { ...row, pov_mode: 'character', pov_character_id: s.mara })).toEqual({ mode: 'character', characterId: s.mara, effectiveId: s.mara });
  // a member who left the cast counts as the narrator
  cast.remove(db, s.storyId, s.mara);
  expect(threadPov(db, { ...row, pov_mode: 'character', pov_character_id: s.mara })).toEqual({ mode: 'character', characterId: s.mara, effectiveId: null });
  expect(threadPov(db, { ...row, pov_mode: 'story', pov_character_id: null })).toEqual({ mode: 'story', characterId: null, effectiveId: null });
  db.close();
});

test('draft, brainstorm and rewrite requests carry the thread point of view and {{char}}; the narrator carries none', () => {
  const { db } = configuredDb();
  const s = makeStory(db);
  stories.update(db, OWNER, s.storyId, { user_name: 'Bert', notes: 'N.' });
  setPov(db, OWNER, s.thread.id, s.mara);

  const draft = contextFor(db, s.storyId, { kind: 'generate', guide: 'G', template: 'Write {n}. {guide}' }, ENV);
  expect(systemOf(draft.messages)).toContain('You write as Mara for Bert');
  expect(systemOf(draft.messages)).toContain(MARA_POV);

  const brainstorm = contextFor(db, s.storyId, { kind: 'brainstorm', question: 'Q' }, ENV);
  expect(systemOf(brainstorm.messages)).toContain(MARA_POV);

  const rewriteThread = threads.get(db, s.thread.id)!;
  const rewrite = rewriteContextFor(db, rewriteThread, 'marked', 'change it', ENV);
  expect(systemOf(rewrite.messages)).toContain(MARA_POV);

  // narrator: no point-of-view block, while the story still has a member
  setPov(db, OWNER, s.thread.id, 'narrator');
  for (const ctx of [
    contextFor(db, s.storyId, { kind: 'generate', guide: 'G', template: 'Write {n}. {guide}' }, ENV),
    contextFor(db, s.storyId, { kind: 'brainstorm', question: 'Q' }, ENV),
    rewriteContextFor(db, threads.get(db, s.thread.id)!, 'marked', 'change it', ENV),
  ]) {
    expect(systemOf(ctx.messages)).not.toContain('## Point of view');
  }
  db.close();
});

test('a check request gets no point-of-view block', async () => {
  const m = startMockOpenAI({ chat: () => ({ stream: [{ choices: [{ delta: { content: '{"findings":[]}' }, finish_reason: 'stop' }] }] }) });
  stops.push(m.stop);
  const db = testDb();
  const s = makeStory(db);
  const connectionId = connections.save(db, { name: 'Mock', baseUrl: m.url });
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: connectionId, model: 'writer-model' });
  editorSettings.update(db, editorSettings.global(db).id, { connection_id: connectionId, model: 'editor-model', prompt: 'You are the editor.' });
  cast.setPov(db, s.storyId, s.mara);
  setPov(db, OWNER, s.thread.id, s.mara);
  const draft = drafts.create(db, s.thread.id, 'G');
  db.query('UPDATE drafts SET generated_text = ? WHERE id = ?').run('Chapter text.', draft.id);
  const { generationId } = startCheck(db, ENV, draft.id);
  const request = getGeneration(db, generationId)!;
  const system = (JSON.parse(request.request_json!) as { messages: { role: string; content: string }[] }).messages.find((x) => x.role === 'system')!.content;
  expect(system).not.toContain('## Point of view');
  // let the mock finish so nothing is left running
  await new Promise<void>((resolve) => {
    const g = getGeneration(db, generationId)!;
    if (!['pending', 'streaming'].includes(g.status)) return resolve();
    subscribe(db, generationId, { onDelta() {}, onEnd: () => resolve() });
  });
  db.close();
});

test('accept stores the thread point of view on the new chapter; a hand-made or imported chapter gets the story\'s', () => {
  const { db } = configuredDb();
  const s = makeStory(db);
  cast.setPov(db, s.storyId, s.ben);
  setPov(db, OWNER, s.thread.id, s.mara);
  const draft = drafts.create(db, s.thread.id, 'G');
  db.query('UPDATE drafts SET generated_text = ? WHERE id = ?').run('Accepted text.', draft.id);
  db.query("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES ('draft', ?, ?, 'done', '{}')").run(s.thread.id, draft.id);
  const { chapterId } = accept(db, draft.id, undefined);
  expect(chapters.get(db, chapterId)!.pov_character_id).toBe(s.mara);

  // a hand-made chapter follows the story's point of view as it is then
  expect(chapters.add(db, s.storyId, 'Hand made.', 'imported').pov_character_id).toBe(s.ben);
  cast.setPov(db, s.storyId, null);
  expect(chapters.add(db, s.storyId, 'Imported.', 'imported').pov_character_id).toBeNull();
  db.close();
});

test('Review Focus 1: a rework keeps its chapter point of view after the story changes', () => {
  const { db } = configuredDb();
  const s = makeStory(db);
  cast.setPov(db, s.storyId, s.mara);
  const chapter = chapters.add(db, s.storyId, 'Chapter one.', 'imported');
  expect(chapter.pov_character_id).toBe(s.mara);
  const { draftId } = openRework(db, chapter.id);
  const rework = threads.get(db, drafts.get(db, draftId)!.thread_id)!;
  expect([rework.pov_mode, rework.pov_character_id]).toEqual(['character', s.mara]);
  cast.setPov(db, s.storyId, s.ben);
  const ctx = rewriteContextFor(db, rework, 'marked', 'change it', ENV);
  expect(systemOf(ctx.messages)).toContain(MARA_POV);
  expect(systemOf(ctx.messages)).not.toContain(BEN_POV);
  expect(chapters.get(db, chapter.id)!.pov_character_id).toBe(s.mara);
  db.close();
});

test('setPov stores a choice and refuses a stranger, a rework, an accepted thread, a missing thread or another owner', () => {
  const { db } = configuredDb();
  const s = makeStory(db);
  expect(refusal(() => setPov(db, OWNER, 9999, 'narrator'))).toEqual({ status: 404, message: 'Thread not found' });
  const other = stories.create(db, 2, { title: 'Someone else', newCharacters: ['Else'] });
  expect(refusal(() => setPov(db, OWNER, threads.active(db, other).id, 'narrator'))).toEqual({ status: 404, message: 'Thread not found' });
  const loose = characters.create(db, OWNER, { name: 'Loose' });
  expect(refusal(() => setPov(db, OWNER, s.thread.id, loose))).toEqual({ status: 400, message: "That character is not in this story's cast." });

  setPov(db, OWNER, s.thread.id, s.mara);
  expect(db.query('SELECT pov_mode, pov_character_id FROM threads WHERE id = ?').get(s.thread.id)).toEqual({ pov_mode: 'character', pov_character_id: s.mara });
  setPov(db, OWNER, s.thread.id, 'narrator');
  expect(db.query('SELECT pov_mode, pov_character_id FROM threads WHERE id = ?').get(s.thread.id)).toEqual({ pov_mode: 'narrator', pov_character_id: null });
  setPov(db, OWNER, s.thread.id, 'story');
  expect(db.query('SELECT pov_mode FROM threads WHERE id = ?').get(s.thread.id)).toEqual({ pov_mode: 'story' });

  const chapter = chapters.add(db, s.storyId, 'Chapter.', 'imported');
  const { draftId } = openRework(db, chapter.id);
  const reworkThread = threads.get(db, drafts.get(db, draftId)!.thread_id)!;
  expect(refusal(() => setPov(db, OWNER, reworkThread.id, 'narrator'))).toEqual({ status: 409, message: "A rework keeps its chapter's point of view." });

  db.query("UPDATE threads SET archived_at = datetime('now') WHERE id = ?").run(s.thread.id);
  expect(refusal(() => setPov(db, OWNER, s.thread.id, 'narrator'))).toEqual({ status: 409, message: ACCEPTED_TEXT });
  db.close();
});

test('the meter estimates the real Generate request for the active thread and its saved guide', () => {
  const { db } = configuredDb();
  const s = makeStory(db);
  setPov(db, OWNER, s.thread.id, s.mara);
  stories.update(db, OWNER, s.storyId, { notes: 'Keep the lamp lit.' });
  chapters.add(db, s.storyId, 'Chapter one.', 'imported');
  threads.setQuestion(db, s.thread.id, 'A question');
  db.query('UPDATE threads SET guide = ? WHERE id = ?').run('Bring the tide in.', s.thread.id);
  const story = stories.byId(db, s.storyId)!;
  const real = contextFor(db, s.storyId, { kind: 'generate', guide: 'Bring the tide in.', template: story.generate_template }, ENV);
  expect(meterFor(db, s.storyId)).toEqual(real.budget);
  db.close();
});

test('every writer request carries the story title; an untitled story sends none', () => {
  const { db } = configuredDb();
  const s = makeStory(db, ['Mara', 'Ben'], 'The first exile');
  const title = `Story title: The first exile ${titleN}`;
  for (const ctx of [
    contextFor(db, s.storyId, { kind: 'generate', guide: 'G', template: 'Write {n}. {guide}' }, ENV),
    contextFor(db, s.storyId, { kind: 'brainstorm', question: 'get ideas based on the title and character' }, ENV),
    contextFor(db, s.storyId, { kind: 'plan', instruction: 'Plan.', request: 'Two chapters.' }, ENV),
    rewriteContextFor(db, threads.get(db, s.thread.id)!, 'marked', 'change it', ENV),
  ]) {
    expect(systemOf(ctx.messages)).toContain(title);
    expect(systemOf(ctx.messages)).toContain('### Mara');
  }
  stories.update(db, OWNER, s.storyId, { title: 'Untitled' });
  expect(systemOf(contextFor(db, s.storyId, { kind: 'brainstorm', question: 'Q' }, ENV).messages)).not.toContain('Story title');
  expect(workbenchState(db, OWNER, s.storyId)!.sent.title).toBe(false);
  db.close();
});

test('the workbench state carries the thread point of view and what a request sends', () => {
  const { db } = configuredDb();
  const empty = stories.create(db, OWNER, { title: 'Empty story' });
  expect(workbenchState(db, OWNER, empty)!.sent).toEqual({ title: true, premise: false, chapters: 0, notes: false, cast: false, povName: null, summaries: null, banned: 0 });

  const s = makeStory(db);
  stories.update(db, OWNER, s.storyId, { notes: '  \n ' });
  expect(workbenchState(db, OWNER, s.storyId)!.sent).toEqual({ title: true, premise: false, chapters: 0, notes: false, cast: true, povName: null, summaries: null, banned: 0 });
  stories.update(db, OWNER, s.storyId, { notes: 'Notes.' });
  chapters.add(db, s.storyId, 'Chapter one.', 'imported');
  cast.setPov(db, s.storyId, s.mara);
  const following = workbenchState(db, OWNER, s.storyId)!;
  expect(following.sent).toEqual({ title: true, premise: false, chapters: 1, notes: true, cast: true, povName: 'Mara', summaries: null, banned: 0 });
  expect(following.thread.pov).toEqual({ mode: 'story', characterId: null, effectiveId: s.mara });
  setPov(db, OWNER, s.thread.id, 'narrator');
  expect(workbenchState(db, OWNER, s.storyId)!.sent.povName).toBeNull();

  // older chapters as summaries: counted once the story says so and at least one older chapter has a summary
  const two = chapters.add(db, s.storyId, 'Chapter two.', 'imported');
  chapters.add(db, s.storyId, 'Chapter three.', 'imported');
  db.query('UPDATE stories SET summarize_older = 1, full_chapters = 1 WHERE id = ?').run(s.storyId);
  expect(workbenchState(db, OWNER, s.storyId)!.sent.summaries).toBeNull();
  db.query("UPDATE chapters SET summary = 'Two, in short.' WHERE id = ?").run(two.id);
  expect(workbenchState(db, OWNER, s.storyId)!.sent.summaries).toEqual({ older: 2, missing: 1 });
  setPov(db, OWNER, s.thread.id, s.ben);
  expect(workbenchState(db, OWNER, s.storyId)!.sent.povName).toBe('Ben');
  db.close();
});

test('the review screen state carries the draft thread point of view', () => {
  const { db } = configuredDb();
  const s = makeStory(db);
  setPov(db, OWNER, s.thread.id, s.mara);
  const draft = drafts.create(db, s.thread.id, 'G');
  db.query('UPDATE drafts SET generated_text = ? WHERE id = ?').run('A paragraph.', draft.id);
  expect(reviewState(db, ENV, OWNER, draft.id)!.pov).toBe('Mara');
  setPov(db, OWNER, s.thread.id, 'narrator');
  expect(reviewState(db, ENV, OWNER, draft.id)!.pov).toBeNull();
  db.close();
});
