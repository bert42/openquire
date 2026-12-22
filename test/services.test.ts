import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections, maskKey, resolveConn } from '../src/lib/server/connections/repo';
import { DEFAULT_BRAINSTORM_TEMPLATE, LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError, toUserError } from '../src/lib/server/errors';
import { parseStCard } from '../src/lib/server/import/st-card';
import { parseStChat } from '../src/lib/server/import/st-chat';
import { splitText } from '../src/lib/server/import/text';
import { LlmError, type ChatParams, type Conn } from '../src/lib/server/llm/client';
import {
  appendToPad,
  createStory,
  deleteConnection,
  importCommit,
  importPreview,
  listModelsFor,
  maskedConnections,
  requestView,
  removeChapter,
  saveChapter,
  saveConnection,
  saveAndTestConnection,
  saveStoryField,
  saveWriterSettings,
  testConnection,
  testModel,
} from '../src/lib/server/services';
import { characters } from '../src/lib/server/characters/repo';
import * as characterService from '../src/lib/server/characters/service';
import { cast } from '../src/lib/server/cast/repo';
import { stories, DEFAULT_GENERATE_TEMPLATE } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { openRework, reworkOf } from '../src/lib/server/review/rework';
import { workbenchState } from '../src/lib/server/workbench/actions';
import { DraftError } from '../src/lib/server/workbench/drafts';
import { BusyError, getGeneration, startGeneration, subscribe, type ChatTarget } from '../src/lib/server/workbench/generations';
import { NotConfiguredError, writerSettings } from '../src/lib/server/models/settings';
import { testDb } from './helpers/db';
import { startMockOpenAI } from './helpers/mock-openai';
import { makePng, textChunk } from './helpers/png';

setDefaultTimeout(20_000);

const OWNER = LOCAL_OWNER_ID;
const ENV: Record<string, string | undefined> = {};

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});
function mock(opts: Parameters<typeof startMockOpenAI>[0] = {}) {
  const m = startMockOpenAI(opts);
  stops.push(m.stop);
  return m;
}
const writerForm = (extra: Record<string, string>) => ({ prompt: 'P', temperature: '0.8', max_tokens: '24000', reasoning_effort: 'medium', ...extra });

/**
 * Runs fn (sync or async) and returns the UserError it throws or rejects with; fails on anything else.
 * @param fn the call expected to be refused
 */
async function refusal(fn: () => unknown): Promise<UserError> {
  try {
    await fn();
  } catch (e) {
    expect(e).toBeInstanceOf(UserError);
    return e as UserError;
  }
  throw new Error('expected a UserError, nothing was thrown');
}

/** A fresh database with one story; returns its ids. */
function storySetup() {
  const db = testDb();
  const sid = stories.create(db, OWNER, { title: 'T', newCharacters: ['Mara'] });
  return { db, sid };
}
const state = (db: Database, sid: number) => workbenchState(db, OWNER, sid)!;

// ---------- stories (ported from legacy/test/stories.test.ts) ----------

test('createStory with no cast: a story with one active thread, no cast, and no character created', () => {
  const db = testDb();
  const id = createStory(db, OWNER, { title: '  T  ' });
  const s = stories.get(db, OWNER, id)!;
  expect(s.title).toBe('T');
  expect(s.generate_template).toBe(DEFAULT_GENERATE_TEMPLATE);
  expect(cast.list(db, id)).toEqual([]);
  // no character is created implicitly, not even a hidden one
  expect(characterService.list(db, OWNER)).toEqual([]);
  expect(db.query('SELECT COUNT(*) AS n FROM characters').get()).toEqual({ n: 0 });
  const threads = db.query('SELECT * FROM threads WHERE story_id = ? AND archived_at IS NULL').all(id);
  expect(threads.length).toBe(1);
  expect(stories.list(db, OWNER).map((x) => x.id)).toEqual([id]);
  // a blank new name is skipped
  const other = createStory(db, OWNER, { title: 'U', characters: [], newCharacter: ['  '] });
  expect(cast.list(db, other)).toEqual([]);
  expect(db.query('SELECT COUNT(*) AS n FROM characters').get()).toEqual({ n: 0 });
});

test('createStory with two existing characters casts them in the order picked', () => {
  const db = testDb();
  const mara = characterService.create(db, OWNER, 'Mara Quill');
  const ewan = characterService.create(db, OWNER, 'Ewan Hale');
  const id = createStory(db, OWNER, { title: 'The Salt Road', characters: [String(ewan), String(mara)] });
  expect(cast.list(db, id).map((m) => [m.characterId, m.position])).toEqual([[ewan, 1], [mara, 2]]);
  // no character was created
  expect(characterService.list(db, OWNER).map((c) => c.name)).toEqual(['Ewan Hale', 'Mara Quill']);
});

test('createStory with one existing and one new: the new one joins the library and comes after the picked one', () => {
  const db = testDb();
  const mara = characterService.create(db, OWNER, 'Mara Quill');
  const id = createStory(db, OWNER, { title: 'The Salt Road', characters: String(mara), newCharacter: ['  Isolde Varr  '] });
  const members = cast.list(db, id);
  expect(members.map((m) => m.name)).toEqual(['Mara Quill', 'Isolde Varr']);
  expect(members[0]!.characterId).toBe(mara);
  const isolde = members[1]!.characterId;
  expect(characterService.get(db, OWNER, isolde)?.stories).toEqual([{ id, title: 'The Salt Road' }]);
  expect(characterService.list(db, OWNER).map((c) => c.name)).toEqual(['Isolde Varr', 'Mara Quill']);
});

test("createStory refuses someone else's character and a made-up id with a 404, and creates nothing", async () => {
  const db = testDb();
  const foreign = characterService.create(db, OWNER + 1, 'Else Brandt');
  const mine = characterService.create(db, OWNER, 'Mara Quill');
  createStory(db, OWNER, { title: 'Empty' });
  for (const bad of [String(foreign), '9999', 'abc', '1.5']) {
    const e = await refusal(() => createStory(db, OWNER, { title: 'T', characters: [String(mine), bad], newCharacter: 'Isolde Varr' }));
    expect([e.status, e.message]).toEqual([404, 'Character not found']);
  }
  expect(stories.list(db, OWNER).map((s) => s.title)).toEqual(['Empty']);
  expect(characterService.list(db, OWNER).map((c) => c.name)).toEqual(['Mara Quill']);
});

test('createStory refuses a blank title before anything is created; a missing story has no workbench', async () => {
  const db = testDb();
  const e = await refusal(() => createStory(db, OWNER, { title: '  ', newCharacter: 'Isolde Varr' }));
  expect([e.status, e.message, e.extra?.field]).toEqual([400, 'Title is required.', 'title']);
  expect(stories.list(db, OWNER)).toEqual([]);
  expect(characterService.list(db, OWNER)).toEqual([]);
  expect(workbenchState(db, OWNER, 999)).toBeNull();
  const id = createStory(db, OWNER, { title: 'My tale', newCharacter: 'Mara' });
  expect(state(db, id).story.title).toBe('My tale');
});

test("a new story gets the brainstorm instruction that names the story's co-author; an existing story keeps its own", () => {
  const db = testDb();
  expect(DEFAULT_BRAINSTORM_TEMPLATE).toContain("Answer as the story's co-author");
  // a row stored without an instruction gets the old column default, and nothing rewrites it afterwards
  db.query('INSERT INTO stories (title, generate_template, owner_id) VALUES (?, ?, ?)').run('Old', 't', OWNER);
  const oldId = (db.query("SELECT id FROM stories WHERE title = 'Old'").get() as { id: number }).id;
  const oldText = stories.get(db, OWNER, oldId)!.brainstorm_template;
  expect(oldText).toContain("Answer as {{char}}'s co-author");
  const id = createStory(db, OWNER, { title: 'New' });
  expect(stories.get(db, OWNER, id)!.brainstorm_template).toBe(DEFAULT_BRAINSTORM_TEMPLATE);
  expect(stories.get(db, OWNER, oldId)!.brainstorm_template).toBe(oldText);
});

test('notes and pad autosave', async () => {
  const { db, sid } = storySetup();
  saveStoryField(db, OWNER, sid, 'notes', 'world <b>rules</b>');
  saveStoryField(db, OWNER, sid, 'idea_pad', 'idea');
  saveStoryField(db, OWNER, sid, 'title', 'New');
  saveStoryField(db, OWNER, sid, 'kicker', 'k');
  const s = stories.get(db, OWNER, sid)!;
  expect([s.notes, s.idea_pad, s.title, s.kicker]).toEqual(['world <b>rules</b>', 'idea', 'New', 'k']);
  expect(appendToPad(db, OWNER, sid, 'more', '3')).toContain('*From the chapter 3 brainstorm, ');
  expect(stories.get(db, OWNER, sid)!.idea_pad).toContain('*From the chapter 3 brainstorm, ');
  const bad = await refusal(() => appendToPad(db, OWNER, sid, 'x', 'zero'));
  expect([bad.status, bad.message]).toEqual([400, 'Chapter must be a positive whole number.']);
  const empty = await refusal(() => appendToPad(db, OWNER, sid, '  ', '1'));
  expect([empty.status, empty.message]).toEqual([400, 'Nothing to add to the idea pad.']);
});

test('appendToPad format', () => {
  const { db, sid } = storySetup();
  const now = new Date('2026-12-10T12:00:00Z');
  stories.appendToPad(db, OWNER, sid, 'idea A', 7, now);
  expect(stories.get(db, OWNER, sid)!.idea_pad).toBe('*From the chapter 7 brainstorm, 2026-12-10:*\n\nidea A');
  stories.appendToPad(db, OWNER, sid, 'idea B', 7, now);
  expect(stories.get(db, OWNER, sid)!.idea_pad).toBe('*From the chapter 7 brainstorm, 2026-12-10:*\n\nidea A\n\n---\n*From the chapter 7 brainstorm, 2026-12-10:*\n\nidea B');
});

test('saving the writer model stores the reported context length unless one is typed', async () => {
  const m = mock({ models: [{ id: 'm', context_length: 131072 }] });
  const { db } = storySetup();
  const cid = connections.save(db, { name: 'Mock', baseUrl: m.url });
  const saved = await saveWriterSettings(db, ENV, OWNER, null, writerForm({ connection_id: String(cid), model: 'm' }));
  expect(saved.settings.context_length).toBe(131072);
  expect(saved.models.map((x) => x.id)).toEqual(['m']);
  expect(writerSettings.global(db).context_length).toBe(131072);
  expect(writerSettings.global(db).model).toBe('m');
  await saveWriterSettings(db, ENV, OWNER, null, writerForm({ connection_id: String(cid), model: 'm', context_length: '8000' }));
  expect(writerSettings.global(db).context_length).toBe(8000);
  await saveWriterSettings(db, ENV, OWNER, null, writerForm({ connection_id: String(cid), model: '', model_custom: 'm' }));
  expect(writerSettings.global(db).context_length).toBe(131072);
  expect((await listModelsFor(db, ENV, cid)).models).toEqual([{ id: 'm', contextLength: 131072 }]);
});

test('the context length re-derives on a model change unless the user typed a value', async () => {
  const m = mock({ models: [{ id: 'A', context_length: 131072 }, { id: 'B', context_length: 65536 }] });
  const { db } = storySetup();
  const cid = connections.save(db, { name: 'Mock', baseUrl: m.url });
  const save = (model: string, ctx: string) => saveWriterSettings(db, ENV, OWNER, null, writerForm({ connection_id: String(cid), model, context_length: ctx }));
  await save('A', '');
  expect(writerSettings.global(db).context_length).toBe(131072);
  await save('B', '131072');
  expect(writerSettings.global(db).context_length).toBe(65536);
  await save('B', '50000');
  expect(writerSettings.global(db).context_length).toBe(50000);
  await save('B', '50000');
  expect(writerSettings.global(db).context_length).toBe(50000);
});

test('a failed model listing still saves the writer settings and warns', async () => {
  const { db } = storySetup();
  const cid = connections.save(db, { name: 'Dead', baseUrl: 'http://127.0.0.1:1/v1' });
  const saved = await saveWriterSettings(db, ENV, OWNER, null, writerForm({ prompt: 'Zed narrates.', connection_id: String(cid), model: 'x' }));
  expect(saved.warning).toContain('Dead');
  const w = writerSettings.global(db);
  expect([w.prompt, w.model, w.connection_id, w.context_length]).toEqual(['Zed narrates.', 'x', cid, null]);
  expect((await listModelsFor(db, ENV, 9999)).warning).toBe('That connection no longer exists.');
  expect(await listModelsFor(db, ENV, null)).toEqual({ models: [] });
});

test('the latest story is the most recently updated one', () => {
  const db = testDb();
  const a = stories.create(db, OWNER, { title: 'A', newCharacters: ['M'] });
  const b = stories.create(db, OWNER, { title: 'B', newCharacters: ['M'] });
  expect(stories.list(db, OWNER)[0]!.id).toBe(b);
  db.query("UPDATE stories SET updated_at = '2999-01-01 00:00:00' WHERE id = ?").run(a);
  expect(stories.list(db, OWNER)[0]!.id).toBe(a);
});

test('unexpected errors are not user errors; known engine errors map to their user texts', () => {
  expect(toUserError(new Error('disk on fire'))).toBeNull();
  expect(toUserError('a string')).toBeNull();
  const busy = toUserError(new BusyError(1))!;
  expect([busy.status, busy.message]).toEqual([409, 'The co-author is still writing. Wait for it or press Stop.']);
  const nc = toUserError(new NotConfiguredError('writer', 7, false))!;
  expect([nc.status, nc.message]).toEqual([400, 'Set a connection and model for the writer first']);
  expect(nc.extra?.link).toEqual({ href: '/settings/writer', label: 'open the writer settings' });
  const llm = toUserError(new LlmError('mock: cannot reach', 'mock', null, 'x'))!;
  expect([llm.status, llm.message]).toEqual([400, 'mock: cannot reach']);
  const draft = toUserError(new DraftError('This draft is empty, so there is nothing to accept.'))!;
  expect([draft.status, draft.message]).toEqual([409, 'This draft is empty, so there is nothing to accept.']);
  const own = new UserError('Nope', 404);
  expect(toUserError(own)).toBe(own);
});

test('story settings autosave title, kicker, byline, lede and the generate instruction', async () => {
  const { db, sid } = storySetup();
  for (const [k, v] of [['byline', 'by Bert'], ['lede', 'Once.'], ['generate_template', 'Write {n}: {guide}']] as const) saveStoryField(db, OWNER, sid, k, v);
  const s = stories.get(db, OWNER, sid)!;
  expect([s.byline, s.lede, s.generate_template]).toEqual(['by Bert', 'Once.', 'Write {n}: {guide}']);
  expect(state(db, sid).templateLacksGuide).toBe(false);
  const unknown = await refusal(() => saveStoryField(db, OWNER, sid, 'owner_id', '2'));
  expect(unknown.status).toBe(400);
  expect(stories.get(db, OWNER, sid)!.owner_id).toBe(OWNER);
  const missing = await refusal(() => saveStoryField(db, OWNER, 999, 'title', 'x'));
  expect([missing.status, missing.message]).toEqual([404, 'Story not found']);
  expect((await refusal(() => saveStoryField(db, OWNER + 1, sid, 'title', 'x'))).status).toBe(404);
});

test('story settings save "Your name" and "Brainstorm instruction"; the instruction may be emptied', async () => {
  const { db, sid } = storySetup();
  const s0 = stories.get(db, OWNER, sid)!;
  expect(s0.user_name).toBe('the author');
  expect(s0.brainstorm_template).toContain('planning conversation between chapters');
  saveStoryField(db, OWNER, sid, 'user_name', 'Bert');
  saveStoryField(db, OWNER, sid, 'brainstorm_template', '');
  const s = stories.get(db, OWNER, sid)!;
  expect([s.user_name, s.brainstorm_template]).toEqual(['Bert', '']);
  const blank = await refusal(() => saveStoryField(db, OWNER, sid, 'user_name', '  '));
  expect([blank.status, blank.message]).toEqual([400, 'Your name cannot be empty.']);
});

test('a generate instruction without {guide} is flagged; a blank title is refused', async () => {
  const { db, sid } = storySetup();
  saveStoryField(db, OWNER, sid, 'generate_template', 'Write chapter {n}.');
  expect(state(db, sid).templateLacksGuide).toBe(true);
  saveStoryField(db, OWNER, sid, 'generate_template', 'Write {n}. {guide}');
  expect(state(db, sid).templateLacksGuide).toBe(false);
  // an empty instruction is a different problem (Generate refuses it), not a missing {guide}
  saveStoryField(db, OWNER, sid, 'generate_template', '  ');
  expect(state(db, sid).templateLacksGuide).toBe(false);
  const empty = await refusal(() => saveStoryField(db, OWNER, sid, 'title', ' '));
  expect([empty.status, empty.message]).toEqual([400, 'Title cannot be empty.']);
  expect(stories.get(db, OWNER, sid)!.title).toBe('T');
});

test('chapter autosave stores the text; a missing body is refused', async () => {
  const { db, sid } = storySetup();
  const chapterId = chapters.add(db, sid, 'Old', 'imported').id;
  saveChapter(db, OWNER, chapterId, 'New');
  expect(chapters.get(db, chapterId)!.body).toBe('New');
  const missing = await refusal(() => saveChapter(db, OWNER, chapterId, undefined));
  expect([missing.status, missing.message]).toEqual([400, 'Chapter text is missing.']);
  const gone = await refusal(() => saveChapter(db, OWNER, 9999, 'x'));
  expect([gone.status, gone.message]).toEqual([404, 'Chapter not found']);
  expect((await refusal(() => saveChapter(db, OWNER + 1, chapterId, 'x'))).status).toBe(404);
});

test('chapter autosave is refused while the chapter is being reworked', async () => {
  const { db, sid } = storySetup();
  const chapterId = chapters.add(db, sid, 'Old', 'imported').id;
  openRework(db, chapterId);
  const busy = await refusal(() => saveChapter(db, OWNER, chapterId, 'New'));
  expect([busy.status, busy.message]).toEqual([409, 'This chapter is being reworked. Resume or discard the rework first.']);
  expect(chapters.get(db, chapterId)!.body).toBe('Old');
});

test('removing a chapter drops its rework and trashes it', () => {
  const { db, sid } = storySetup();
  const chapterId = chapters.add(db, sid, 'Old', 'imported').id;
  const other = chapters.add(db, sid, 'Other', 'imported').id;
  const { draftId } = openRework(db, chapterId);
  const kept = openRework(db, other);
  removeChapter(db, chapterId);
  expect(chapters.get(db, chapterId)!.deleted_at).not.toBeNull();
  expect(reworkOf(db, chapterId)).toBeNull();
  expect(db.query('SELECT 1 FROM drafts WHERE id = ?').get(draftId)).toBeNull();
  expect(reworkOf(db, other)?.draftId).toBe(kept.draftId);
  removeChapter(db, 9999);
});

// Legacy: "story page renders cards with error slots per block" checked markup. What the page needs from the server
// is the chapter number of the brainstorm title and the story's own id for the export link.
test('the workbench state carries the brainstorm chapter number and the story', () => {
  const { db, sid } = storySetup();
  expect(state(db, sid).chapterNumber).toBe(1);
  expect(state(db, sid).story.id).toBe(sid);
  chapters.add(db, sid, '# One', 'imported');
  expect(state(db, sid).chapterNumber).toBe(2);
});

test('empty states: no chapters, no answer, no draft', () => {
  const { db, sid } = storySetup();
  const st = state(db, sid);
  expect(st.chapters).toEqual([]);
  expect(st.answer).toBeNull();
  expect(st.draft).toBeNull();
  chapters.add(db, sid, '# One', 'imported');
  expect(state(db, sid).chapters.length).toBe(1);
});

test('the storyline marks the latest chapter: the last one when none was accepted', () => {
  const { db, sid } = storySetup();
  const a = chapters.add(db, sid, '# One', 'imported');
  const b = chapters.add(db, sid, '# Two', 'imported');
  expect(state(db, sid).chapters).toEqual([
    { id: a.id, position: 1, title: 'One', latest: false, rework: false },
    { id: b.id, position: 2, title: 'Two', latest: true, rework: false },
  ]);
  chapters.move(db, b.id, 'up');
  expect(state(db, sid).chapters.map((c) => [c.id, c.latest])).toEqual([
    [b.id, false],
    [a.id, true],
  ]);
});

test('the storyline marks the most recently accepted chapter, wherever it sits, else the last one', () => {
  const { db, sid } = storySetup();
  const latest = () => state(db, sid).chapters.filter((c) => c.latest).map((c) => c.id);
  const one = chapters.add(db, sid, '# One', 'generated');
  const two = chapters.add(db, sid, '# Two', 'generated');
  // Imported after the accepted ones: the last in the list, but not what was last accepted.
  chapters.add(db, sid, '# Three', 'imported');
  expect(latest()).toEqual([two.id]);
  // Moving the latest accepted chapter up keeps it marked.
  chapters.move(db, two.id, 'up');
  expect(latest()).toEqual([two.id]);
  expect(latest()).not.toContain(one.id);
  const other = stories.create(db, OWNER, { title: 'U', newCharacters: ['M'] });
  chapters.add(db, other, '# A', 'imported');
  const last = chapters.add(db, other, '# B', 'imported');
  expect(state(db, other).chapters.filter((c) => c.latest).map((c) => c.id)).toEqual([last.id]);
});

test('pad append returns the updated idea pad for the page', () => {
  const { db, sid } = storySetup();
  const pad = appendToPad(db, OWNER, sid, '  idea  ', '1');
  expect(pad).toBe(stories.get(db, OWNER, sid)!.idea_pad);
  expect(pad.endsWith('\n\nidea')).toBe(true);
});

// ---------- connections (ported from legacy/test/connections.test.ts) ----------

test('save/list/remove round-trip', () => {
  const db = testDb();
  const id = connections.save(db, { name: 'A', baseUrl: 'http://a/v1', apiKey: 'k' });
  expect(connections.list(db).map((r) => r.name)).toEqual(['A']);
  expect(connections.get(db, id)?.api_key).toBe('k');
  connections.save(db, { id, name: 'A2', baseUrl: 'http://a/v1', apiKeyEnv: 'FOO' });
  const r = connections.get(db, id)!;
  expect(r.name).toBe('A2');
  expect(r.api_key).toBeNull();
  expect(r.api_key_env).toBe('FOO');
  connections.save(db, { id, name: 'A2', baseUrl: 'http://a/v1', apiKey: 'k2' });
  expect(connections.get(db, id)?.api_key).toBe('k2');
  expect(connections.get(db, id)?.api_key_env).toBeNull();
  connections.remove(db, id);
  expect(connections.list(db)).toEqual([]);
  expect(connections.get(db, id)).toBeNull();
});

test('maskKey', () => {
  expect(maskKey('sk-or-v1-abcdef123456')).toBe('sk-or-…3456');
  expect(maskKey('short')).toBe('••••');
  expect(maskKey('0123456789')).toBe('••••');
});

test('resolveConn reads key from env and throws when unset', () => {
  const db = testDb();
  const id = connections.save(db, { name: 'OpenRouter', baseUrl: 'http://x/v1', apiKeyEnv: 'OPENROUTER_API_KEY' });
  const row = connections.get(db, id)!;
  expect(resolveConn(row, { OPENROUTER_API_KEY: 'abc' }, db).apiKey).toBe('abc');
  expect(() => resolveConn(row, {}, db)).toThrow('OpenRouter: environment variable OPENROUTER_API_KEY is not set');
  expect(() => resolveConn(row, { OPENROUTER_API_KEY: '' }, db)).toThrow(LlmError);
});

test('the settings list never contains the full key', () => {
  const db = testDb();
  saveConnection(db, { name: 'OR', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-or-v1-abcdef123456' });
  saveConnection(db, { name: 'Env', baseUrl: 'https://x/v1', apiKeyEnv: 'SOME_KEY' });
  const list = maskedConnections(db);
  expect(list.map((c) => [c.name, c.maskedKey, c.api_key_env])).toEqual([
    ['Env', null, 'SOME_KEY'],
    ['OR', 'sk-or-…3456', null],
  ]);
  expect(JSON.stringify(list)).not.toContain('abcdef123456');
  expect(list.every((c) => !('api_key' in c))).toBe(true);
});

test('blank apiKey on update keeps the stored key', () => {
  const db = testDb();
  const id = connections.save(db, { name: 'OR', baseUrl: 'http://x/v1', apiKey: 'sk-or-v1-abcdef123456' });
  expect(saveConnection(db, { id: String(id), name: 'OR2', baseUrl: 'http://x/v1', apiKey: '', apiKeyEnv: '' })).toBe(id);
  const r = connections.get(db, id)!;
  expect(r.name).toBe('OR2');
  expect(r.api_key).toBe('sk-or-v1-abcdef123456');
});

test('deleteConnection removes the connection', () => {
  const db = testDb();
  const id = connections.save(db, { name: 'X', baseUrl: 'http://x/v1' });
  deleteConnection(db, id);
  expect(connections.list(db)).toEqual([]);
});

test('test-connection success lists models, sorted, and stores the outcome', async () => {
  const m = mock({ models: [{ id: 'b' }, { id: 'a', context_length: 8000 }] });
  const db = testDb();
  const id = connections.save(db, { name: 'local', baseUrl: m.url });
  expect(await testConnection(db, ENV, id)).toEqual({
    status: 'works',
    models: [
      { id: 'a', contextLength: 8000 },
      { id: 'b', contextLength: null },
    ],
  });
  const row = connections.get(db, id)!;
  expect(row.test_status).toBe('works');
  expect(row.model_count).toBe(2);
  expect(row.tested_at).not.toBeNull();
  expect(row.test_error).toBeNull();
});

test('test-connection with missing env var fails with its own hint, without a request', async () => {
  const m = mock();
  const db = testDb();
  const id = connections.save(db, { name: 'OpenRouter', baseUrl: m.url, apiKeyEnv: 'OPENROUTER_API_KEY' });
  expect(await testConnection(db, ENV, id)).toEqual({
    status: 'failing',
    failure: {
      kind: 'env',
      message: 'OpenRouter: environment variable OPENROUTER_API_KEY is not set',
      hint: 'The variable OPENROUTER_API_KEY is not set where OpenQuire runs.',
    },
  });
  expect(m.requests).toEqual([]);
  expect(connections.get(db, id)!.test_status).toBe('failing');
});

test('test-connection unreachable fails with the address hint and stores both lines', async () => {
  const db = testDb();
  const id = connections.save(db, { name: 'walter-litellm', baseUrl: 'http://127.0.0.1:1/v1' });
  const verdict = await testConnection(db, ENV, id);
  expect(verdict.status).toBe('failing');
  if (verdict.status !== 'failing') throw new Error('expected a failing verdict');
  expect(verdict.failure.kind).toBe('unreachable');
  expect(verdict.failure.hint).toBe('Could not reach the server. Check the address and that it is running.');
  expect(connections.get(db, id)!.test_error).toBe(`${verdict.failure.message}\n${verdict.failure.hint}`);
});

test('save and test stores a good connection as working', async () => {
  const m = mock({ models: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }] });
  const db = testDb();
  const { id, verdict } = await saveAndTestConnection(db, ENV, { name: 'New', baseUrl: m.url });
  expect(verdict).toEqual({ status: 'works', models: [{ id: 'm1', contextLength: null }, { id: 'm2', contextLength: null }, { id: 'm3', contextLength: null }] });
  const row = connections.get(db, id)!;
  expect([row.test_status, row.model_count, row.test_error]).toEqual(['works', 3, null]);
  expect(row.tested_at).not.toBeNull();
});

test('a refused key is still saved, failing, with the provider message and the key hint', async () => {
  const m = mock({ modelsReply: (headers) => (headers.authorization === 'Bearer bad-key' ? { status: 401, json: { error: { message: 'No auth credentials found' } } } : null) });
  const db = testDb();
  const { id, verdict } = await saveAndTestConnection(db, ENV, { name: 'Bad', baseUrl: m.url, apiKey: 'bad-key' });
  expect(verdict.status).toBe('failing');
  if (verdict.status !== 'failing') throw new Error('expected a failing verdict');
  expect(verdict.failure.kind).toBe('key');
  expect(verdict.failure.message).toContain('No auth credentials found');
  expect(verdict.failure.hint).toBe('The key was refused. Check that it is complete and still valid.');
  const row = connections.get(db, id)!;
  expect(row.test_status).toBe('failing');
  expect(row.test_error).toContain('No auth credentials found');
  expect(row.test_error).toContain('The key was refused.');
});

test('editing a working connection with a bad key clears the old status before the test', async () => {
  const db = testDb();
  const good = mock({ models: [{ id: 'm' }] });
  const id = connections.save(db, { name: 'Mine', baseUrl: good.url, apiKey: 'good-key' });
  expect((await testConnection(db, ENV, id)).status).toBe('works');
  let seen: string | null | undefined;
  const bad = mock({
    modelsReply: () => {
      seen = connections.get(db, id)!.test_status;
      return { status: 401, json: { error: { message: 'No auth credentials found' } } };
    },
  });
  const { verdict } = await saveAndTestConnection(db, ENV, { id: String(id), name: 'Mine', baseUrl: bad.url, apiKey: 'bad-key' });
  expect(seen).toBeNull();
  expect(verdict.status).toBe('failing');
  expect(connections.get(db, id)!.test_status).toBe('failing');
});

test('a hanging provider times out at the test limit with the timeout hint', async () => {
  const hanging = Bun.serve({ port: 0, hostname: '127.0.0.1', idleTimeout: 60, fetch: () => new Promise<Response>(() => {}) });
  try {
    const db = testDb();
    const id = connections.save(db, { name: 'Hang', baseUrl: `http://127.0.0.1:${hanging.port}/v1`, timeoutMs: 60000 });
    const verdict = await testConnection(db, ENV, id, 200);
    expect(verdict).toEqual({
      status: 'failing',
      failure: { kind: 'timeout', message: 'Hang: no response within 0.2s', hint: 'The server did not answer within 0.2 seconds.' },
    });
    expect(connections.get(db, id)!.test_status).toBe('failing');
    expect(connections.get(db, id)!.test_error).toContain('within 0.2 seconds');
  } finally {
    hanging.stop(true);
  }
});

test('an empty model list is a working connection with zero models', async () => {
  const m = mock({ models: [] });
  const db = testDb();
  const { verdict } = await saveAndTestConnection(db, ENV, { name: 'Empty', baseUrl: m.url });
  expect(verdict).toEqual({ status: 'works', models: [] });
  expect(connections.list(db)[0]!.model_count).toBe(0);
});

test('an answer that is not a model list fails with its own sentence', async () => {
  for (const reply of [{ status: 200, json: { nope: true } }, { status: 200, text: '<html>not a model list</html>' }]) {
    const m = mock({ modelsReply: () => reply });
    const db = testDb();
    const { verdict } = await saveAndTestConnection(db, ENV, { name: 'Odd', baseUrl: m.url });
    expect(verdict).toEqual({ status: 'failing', failure: { kind: 'not-models', message: 'The server answered, but not with a model list.', hint: '' } });
  }
});

test('a failed generation leaves a connection status as it was', async () => {
  const { db, sid } = storySetup();
  const good = mock({ models: [{ id: 'm' }] });
  const id = connections.save(db, { name: 'Mine', baseUrl: good.url });
  expect((await testConnection(db, ENV, id)).status).toBe('works');
  const threadId = (db.query('SELECT id FROM threads WHERE story_id = ?').get(sid) as { id: number }).id;
  const conn: Conn = { name: 'mock', baseUrl: 'http://127.0.0.1:1/v1', apiKey: null, timeoutMs: 5000, extraHeaders: {} };
  const messageId = Number(db.query("INSERT INTO messages (thread_id, role) VALUES (?, 'assistant')").run(threadId).lastInsertRowid);
  const genId = startGeneration(db, { scope: { threadId }, target: { kind: 'brainstorm', messageId } as ChatTarget, conn, params: { model: 'm', messages: [{ role: 'user', content: 'x' }], temperature: 0, maxTokens: 1, reasoningEffort: 'off' } });
  await new Promise<void>((resolve) => {
    const row = getGeneration(db, genId);
    if (row && !['pending', 'streaming'].includes(row.status)) return resolve();
    subscribe(db, genId, { onDelta() {}, onEnd: () => resolve() });
  });
  expect(getGeneration(db, genId)!.status).toBe('error');
  expect(connections.get(db, id)!.test_status).toBe('works');
  expect(connections.get(db, id)!.model_count).toBe(1);
});

test('a new connection starts untested', () => {
  const db = testDb();
  const id = connections.save(db, { name: 'Fresh', baseUrl: 'http://x/v1' });
  const row = connections.get(db, id)!;
  expect([row.test_status, row.tested_at, row.model_count, row.test_error]).toEqual([null, null, null, null]);
});

test('test-model shows latency, usage and reply, and sends the pinned request', async () => {
  const m = mock({ chat: () => ({ status: 200, json: { choices: [{ message: { content: ' pong ' } }], usage: { prompt_tokens: 9, completion_tokens: 2 } } }) });
  const db = testDb();
  const id = connections.save(db, { name: 'local', baseUrl: m.url });
  const r = await testModel(db, ENV, id, ' m1 ');
  expect(r).toMatchObject({ promptTokens: 9, completionTokens: 2, content: 'pong' });
  expect(r.ms).toBeGreaterThanOrEqual(0);
  const body = m.requests.find((x) => x.path === '/v1/chat/completions')!.body;
  expect(body).toMatchObject({ model: 'm1', max_tokens: 64, temperature: 0, messages: [{ role: 'user', content: 'Reply with the single word: pong' }] });
  const none = await refusal(() => testModel(db, ENV, id, '  '));
  expect([none.status, none.message]).toEqual([400, 'Enter a model id to test.']);
});

test('test-model failure shows the LlmError message', async () => {
  const m = mock({ chat: () => ({ status: 404, json: { error: { message: 'no such model' } } }) });
  const db = testDb();
  const id = connections.save(db, { name: 'local', baseUrl: m.url });
  const e = await refusal(() => testModel(db, ENV, id, 'nope'));
  expect(e.status).toBe(502);
  expect(e.message).toContain('local 404: no such model');
});

test('invalid extra headers → 400 with hint', async () => {
  const db = testDb();
  const e = await refusal(() => saveConnection(db, { name: 'X', baseUrl: 'http://x/v1', extraHeaders: '{nope' }));
  expect([e.status, e.message]).toEqual([400, 'Extra headers must be a JSON object, e.g. {"HTTP-Referer": "http://localhost"}']);
  expect(connections.list(db)).toEqual([]);
});

test('saveConnection validation: name, URL, timeout, duplicate name', async () => {
  const db = testDb();
  connections.save(db, { name: 'X', baseUrl: 'http://x/v1' });
  const msg = async (form: Record<string, string>) => (await refusal(() => saveConnection(db, form))).message;
  expect(await msg({ name: 'X', baseUrl: 'http://y/v1' })).toContain('already exists');
  expect(await msg({ name: 'X', baseUrl: 'http://y/v1' })).toBe('A connection named "X" already exists.');
  expect(await msg({ name: '', baseUrl: 'http://y/v1' })).toBe('Name is required.');
  expect(await msg({ name: 'Y', baseUrl: 'nope' })).toBe('Base URL must be a full URL, e.g. https://openrouter.ai/api/v1');
  expect(await msg({ name: 'Y', baseUrl: 'ftp://y/v1' })).toBe('Base URL must start with http:// or https://');
  expect(await msg({ name: 'Y', baseUrl: 'http://y/v1', timeoutMs: '1.5' })).toBe('Timeout must be a whole number of milliseconds.');
  const missing = await refusal(() => saveConnection(db, { id: '999', name: 'Y', baseUrl: 'http://y/v1' }));
  expect([missing.status, missing.message]).toEqual([404, 'Not found']);
  expect(connections.list(db).length).toBe(1);
});

// Legacy: "test routes build HX-Retarget only from whole-number ids". Ids are numbers here; what remains is the
// not-found answer for a connection that does not exist.
test('test-connection and test-model on a missing connection → 404', async () => {
  const db = testDb();
  for (const call of [() => testConnection(db, ENV, 999), () => testModel(db, ENV, 999, 'm')]) {
    const e = await refusal(call);
    expect([e.status, e.message]).toEqual([404, 'Connection not found.']);
  }
});

// ---------- import (ported from legacy/test/import.test.ts) ----------

test('splitText whole is one candidate', () => {
  expect(splitText('# A\nx\n# B\ny', 'whole').map((x) => x.title)).toEqual(['A']);
});

test('splitText split mode', () => {
  const c = splitText('intro\n\n# One\na\n# Two\nb', 'split');
  expect(c.map((x) => x.title)).toEqual(['Chapter 1', 'One', 'Two']);
  expect(splitText('# One\na\n## Sub\nb', 'split')).toHaveLength(1);
});

test('parseStChat keeps only heading-led AI messages, in order', () => {
  const lines = [
    { chat_metadata: {} },
    { is_user: false, mes: '# Chapter One\nx' },
    { is_user: true, mes: 'CONTINUITY FACT-SHEET' },
    { is_user: false, mes: 'Excellent question, co-author.' },
    { is_user: false, mes: '  ## Chapter Two · B\ny' },
    { is_user: false, is_system: true, mes: '# sys' },
  ]
    .map((o) => JSON.stringify(o))
    .join('\n');
  expect(parseStChat(lines).map((c) => c.title)).toEqual(['Chapter One', 'Chapter Two · B']);
});

test('parseStChat malformed line', () => expect(() => parseStChat('{}\n{oops')).toThrow('Line 2 is not valid JSON'));

test('parseStCard v2 png prefers ccv3', () => {
  const png = makePng([textChunk('chara', { name: 'Old' }), textChunk('ccv3', { data: { name: 'New', description: 'D', system_prompt: 'S' } })]);
  expect(parseStCard(png)).toEqual({ name: 'New', description: 'D', voice: '', systemPrompt: 'S' });
  expect(parseStCard(makePng([textChunk('chara', { name: 'Old' })])).name).toBe('Old');
});

test('parseStCard maps personality and scenario, from JSON bytes', () => {
  const json = new TextEncoder().encode(JSON.stringify({ name: 'M', description: 'Desc', personality: 'Dry', scenario: 'Rain' }));
  expect(parseStCard(json)).toEqual({ name: 'M', description: 'Desc\n\nPersonality: Dry\n\nScenario: Rain', voice: '', systemPrompt: '' });
});

test('parseStCard png without card', () => expect(() => parseStCard(makePng([]))).toThrow('No character data found in this PNG'));

test('preview → commit adds only checked chapters as imported', async () => {
  const { db, sid } = storySetup();
  const candidates = importPreview(db, OWNER, sid, { source: 'text', mode: 'split', text: '# One\na\n# Two\nb\n# Three\nc', files: [] });
  expect(candidates.map((c) => c.body)).toEqual(['# One\na', '# Two\nb', '# Three\nc']);
  const form: Record<string, unknown> = { count: '3' };
  for (const [i, c] of candidates.entries()) {
    form[`body_${i}`] = c.body;
    if (i !== 1) form[`include_${i}`] = 'on';
  }
  expect(importCommit(db, OWNER, sid, form)).toBe(2);
  expect(chapters.list(db, sid).map((c) => [c.title, c.origin])).toEqual([
    ['One', 'imported'],
    ['Three', 'imported'],
  ]);
  const e = await refusal(() => importCommit(db, OWNER, sid, { count: 'x' }));
  expect([e.status, e.message]).toEqual([400, 'The import list is missing.']);
  // text and files are pooled; whole mode keeps each input in one piece; empty inputs are skipped
  expect(importPreview(db, OWNER, sid, { source: 'text', mode: 'whole', text: ' ', files: ['# A\nx\n# B', '# C'] }).map((c) => c.title)).toEqual(['A', 'C']);
  const nothing = await refusal(() => importPreview(db, OWNER, sid, { source: 'text', mode: 'split', text: '  ', files: [] }));
  expect([nothing.status, nothing.message]).toEqual([400, 'Paste some text or choose a file first.']);
  const noChat = await refusal(() => importPreview(db, OWNER, sid, { source: 'chat', mode: 'split', text: '', files: [] }));
  expect(noChat.message).toBe('Choose a SillyTavern chat file (.jsonl) first.');
  expect((await refusal(() => importCommit(db, OWNER, 999, form))).status).toBe(404);
});

test('preview of a bad chat file names the problem', async () => {
  const { db, sid } = storySetup();
  const e = await refusal(() => importPreview(db, OWNER, sid, { source: 'chat', mode: 'split', text: '', files: ['{}\n{oops'] }));
  expect(e.status).toBe(400);
  expect(e.message).toContain('Could not read the import: ');
  expect(e.message).toContain('Line 2 is not valid JSON');
});

// ---------- model settings form validation ----------

test('writer settings validation errors name their field', async () => {
  const { db } = storySetup();
  const before = writerSettings.global(db);
  const cases: [Record<string, string>, string, string][] = [
    [{ temperature: '3' }, 'temperature', 'Temperature must be a number between 0 and 2.'],
    [{ max_tokens: '0' }, 'max_tokens', 'Max output tokens must be a positive whole number.'],
    [{ reasoning_effort: 'max' }, 'reasoning_effort', 'Reasoning effort must be off, low, medium or high.'],
    [{ connection_id: '42' }, 'connection_id', 'Choose one of the saved connections.'],
    [{ context_length: 'lots' }, 'context_length', 'Context length must be a positive whole number or blank.'],
  ];
  for (const [extra, field, message] of cases) {
    const e = await refusal(() => saveWriterSettings(db, ENV, OWNER, null, writerForm(extra)));
    expect([e.status, e.message, e.extra?.field]).toEqual([400, message, field]);
  }
  expect(writerSettings.global(db)).toEqual(before);
  expect((await refusal(() => saveWriterSettings(db, ENV, OWNER, 999, writerForm({})))).status).toBe(404);
});

// ---------- what was sent (ported from the legacy /generations/:id/request test) ----------

test('what was sent shows parameters, each message, the estimate and usage', async () => {
  const m = mock({ chat: () => ({ stream: [{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } }, '[DONE]'] }) });
  const conn: Conn = { name: 'mock', baseUrl: m.url, apiKey: null, timeoutMs: 5000, extraHeaders: {} };
  const params: ChatParams = {
    model: 'mock-model',
    messages: [
      { role: 'system', content: 'You are Mara.' },
      { role: 'user', content: 'What if <b>the inn</b> burns?' },
    ],
    temperature: 0.7,
    maxTokens: 500,
    reasoningEffort: 'low',
  };
  const { db, sid } = storySetup();
  const threadId = (db.query('SELECT id FROM threads WHERE story_id = ?').get(sid) as { id: number }).id;
  const messageId = Number(db.query("INSERT INTO messages (thread_id, role) VALUES (?, 'assistant')").run(threadId).lastInsertRowid);
  const id = startGeneration(db, { scope: { threadId }, target: { kind: 'brainstorm', messageId } as ChatTarget, conn, params });
  await new Promise<void>((resolve) => {
    const row = getGeneration(db, id);
    if (row && !['pending', 'streaming'].includes(row.status)) return resolve();
    subscribe(db, id, { onDelta() {}, onEnd: () => resolve() });
  });
  const view = requestView(db, id)!;
  expect(view.body).toMatchObject({ model: 'mock-model', temperature: 0.7, max_tokens: 500 });
  expect(JSON.stringify(view.body)).toContain('low');
  expect(view.messages).toEqual(params.messages);
  expect(view.messages.map((x) => x.role)).toEqual(['system', 'user']);
  expect(view.estimate).toBe(11); // ceil(42 chars / 4)
  expect(view.usage).toEqual({ promptTokens: 12, completionTokens: 3 });
  expect(requestView(db, 999)).toBeNull();
});


// ---------- unique titles and names ----------

test('createStory refuses a title the user already has, in any case and spacing, and creates nothing', async () => {
  const db = testDb();
  createStory(db, OWNER, { title: 'The Salt Road' });
  const e = await refusal(() => createStory(db, OWNER, { title: '  the  SALT road ', newCharacter: 'Isolde Varr' }));
  expect([e.status, e.message, e.extra?.field]).toEqual([409, 'A story titled "the  SALT road" already exists.', 'title']);
  expect(stories.list(db, OWNER).map((s) => s.title)).toEqual(['The Salt Road']);
  expect(characterService.list(db, OWNER)).toEqual([]);
  expect(createStory(db, OWNER, { title: 'The Salt Road, Again' })).toBeGreaterThan(0);
  expect(createStory(db, OWNER + 1, { title: 'The Salt Road' })).toBeGreaterThan(0);
});

test('createStory refuses a new name the library has, or one typed twice, and creates nothing', async () => {
  const db = testDb();
  characterService.create(db, OWNER, 'Mara Quill');
  characterService.create(db, OWNER + 1, 'Ewan Hale');
  const e = await refusal(() => createStory(db, OWNER, { title: 'T', newCharacter: ['Isolde Varr', ' mara  quill '] }));
  expect([e.status, e.message]).toEqual([409, 'A character named "mara  quill" already exists.']);
  const twice = await refusal(() => createStory(db, OWNER, { title: 'T', newCharacter: ['Isolde Varr', 'ISOLDE   varr'] }));
  expect([twice.status, twice.message]).toEqual([409, 'A character named "ISOLDE   varr" already exists.']);
  expect(stories.list(db, OWNER)).toEqual([]);
  expect(characterService.list(db, OWNER).map((c) => c.name)).toEqual(['Mara Quill']);
  // another owner's name does not count
  const id = createStory(db, OWNER, { title: 'T', newCharacter: ['Ewan Hale'] });
  expect(cast.list(db, id).map((m) => m.name)).toEqual(['Ewan Hale']);
});

test('the title autosave refuses another story\'s title, allows its own with a changed case, ignores other owners', async () => {
  const db = testDb();
  const salt = createStory(db, OWNER, { title: 'The Salt Road' });
  const glass = createStory(db, OWNER, { title: 'Glass Harbour' });
  createStory(db, OWNER + 1, { title: 'Ninefold' });
  saveStoryField(db, OWNER, salt, 'title', 'THE SALT  ROAD');
  expect(stories.get(db, OWNER, salt)!.title).toBe('THE SALT  ROAD');
  const e = await refusal(() => saveStoryField(db, OWNER, glass, 'title', ' the salt road '));
  expect([e.status, e.message, e.extra?.field]).toEqual([409, 'A story titled "the salt road" already exists.', 'title']);
  expect(stories.get(db, OWNER, glass)!.title).toBe('Glass Harbour');
  saveStoryField(db, OWNER, glass, 'title', 'Ninefold');
  expect(stories.get(db, OWNER, glass)!.title).toBe('Ninefold');
});

test('old stories that share a title keep working: other fields save, and so does the title they have', async () => {
  const db = testDb();
  const a = stories.create(db, OWNER, { title: 'Twin' });
  const b = stories.create(db, OWNER, { title: 'twin' });
  saveStoryField(db, OWNER, b, 'kicker', 'k');
  expect(stories.get(db, OWNER, b)!.kicker).toBe('k');
  expect((await refusal(() => saveStoryField(db, OWNER, b, 'title', 'twin'))).status).toBe(409);
  saveStoryField(db, OWNER, a, 'title', 'Twin One');
  saveStoryField(db, OWNER, b, 'title', 'Twin');
  expect(stories.get(db, OWNER, b)!.title).toBe('Twin');
});
