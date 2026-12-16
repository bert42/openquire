import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections } from '../src/lib/server/connections/repo';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import { characters } from '../src/lib/server/characters/repo';
import * as characterService from '../src/lib/server/characters/service';
import { writerSettings } from '../src/lib/server/models/settings';
import { getGeneration, markInterrupted, subscribe } from '../src/lib/server/workbench/generations';
import { BUILDER_INSTRUCTION } from '../src/lib/server/builder/prompts';
import type { Sheet } from '../src/lib/server/builder/reply';
import { applyExpansion, createFromDraft, discardDraft, draft, expansion, openDrafts, startExpansion, startSheet, stopDraft } from '../src/lib/server/builder/drafts';
import { testDb } from './helpers/db';
import { startMockOpenAI, type MockReply } from './helpers/mock-openai';

setDefaultTimeout(20_000);

const ENV: Record<string, string | undefined> = {};
const OWNER = LOCAL_OWNER_ID;
const OTHER = LOCAL_OWNER_ID + 1;
const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const SHEET: Sheet = {
  name: 'Iris Vale',
  tags: ['gruff', 'poetic'],
  personality: 'She keeps the light and writes poems on tide tables.',
  looks: 'A weathered woman in oilskins.',
  voice: 'Short flat sentences. "The lamp\'s lit."',
};
const SHEET_JSON = JSON.stringify(SHEET);

const chunk = (content: string) => ({ choices: [{ delta: { content } }] });
const streamed = (text: string, completion = 20): MockReply => ({
  stream: [chunk(text.slice(0, 10)), chunk(text.slice(10)), { choices: [], usage: { prompt_tokens: 100, completion_tokens: completion } }, '[DONE]'],
});
const slow: MockReply = { stream: [chunk('Part'), { delayMs: 5000 }, chunk('.'), '[DONE]'] };

/** A database with the writer configured to a mock provider answering with the queued replies in turn. */
function setup(opts: { replies?: MockReply[]; configure?: boolean } = {}) {
  const queue = [...(opts.replies ?? [])];
  const m = startMockOpenAI({ chat: () => queue.shift() ?? streamed(SHEET_JSON) });
  stops.push(m.stop);
  const db = testDb();
  if (opts.configure !== false) {
    const cid = connections.save(db, { name: 'Mock', baseUrl: m.url });
    writerSettings.update(db, writerSettings.global(db).id, { connection_id: cid, model: 'writer-model', temperature: 0.5, max_tokens: 1234, reasoning_effort: 'low' });
  }
  return { db, mock: m };
}

/** Resolves once the generation has ended (its onEnd has run by then). */
function ended(db: Database, id: number): Promise<string> {
  return new Promise((resolve) => {
    const row = getGeneration(db, id)!;
    if (!['pending', 'streaming'].includes(row.status)) return resolve(row.status);
    subscribe(db, id, { onDelta() {}, onEnd: (s) => resolve(s) });
  });
}

/** Resolves once the run has started delivering text. */
function started(db: Database, id: number): Promise<void> {
  return new Promise((resolve) => subscribe(db, id, { onDelta: () => resolve(), onEnd: () => resolve() }));
}

/** The thrown error, or null when the call did not throw. */
function thrown(fn: () => unknown): Promise<unknown> {
  return Promise.resolve()
    .then(fn)
    .then(
      () => null,
      (e) => e,
    );
}

/** The refusal of a call, as status and message. */
async function refusal(fn: () => unknown) {
  const e = await thrown(fn);
  if (!(e instanceof UserError)) throw new Error(`expected a refusal, got ${e}`);
  return { status: e.status, message: e.message };
}

/** A character with the given fields. */
function makeCharacter(db: Database, name: string, fields: { personality?: string; looks?: string; voice?: string; tags?: string[] } = {}): number {
  const id = characterService.create(db, OWNER, name);
  characterService.saveField(db, OWNER, id, 'personality', fields.personality ?? '');
  characterService.saveField(db, OWNER, id, 'looks', fields.looks ?? '');
  characterService.saveField(db, OWNER, id, 'voice', fields.voice ?? '');
  characterService.setTags(db, OWNER, id, fields.tags ?? []);
  return id;
}

test('startSheet refuses a blank description, 2001 characters and no writer configured', async () => {
  const { db } = setup();
  expect(await refusal(() => startSheet(db, ENV, OWNER, '   '))).toMatchObject({ status: 400 });
  expect(await refusal(() => startSheet(db, ENV, OWNER, 'a'.repeat(2001)))).toMatchObject({ status: 400 });

  const bare = testDb();
  expect(await refusal(() => startSheet(bare, ENV, OWNER, 'A retired keeper.'))).toEqual({ status: 400, message: 'Set a connection and model for the writer first' });
});

test('a draft or an expansion over the writer model\'s global context is refused with the writer sentence, and nothing is stored', async () => {
  const { db } = setup();
  const id = makeCharacter(db, 'Iris Vale', { looks: 'Oilskins.' });
  writerSettings.update(db, writerSettings.global(db).id, { context_length: 10 });
  const sentence = /^This needs about [\d,]+ tokens, but the writer model takes 10\. Choose a model with a larger context in the writer settings\.$/;
  const sheet = await refusal(() => startSheet(db, ENV, OWNER, 'A retired keeper.'));
  expect(sheet.status).toBe(400);
  expect(sheet.message).toMatch(sentence);
  expect((await refusal(() => startExpansion(db, ENV, OWNER, id, 'More voice.'))).message).toMatch(sentence);
  expect(db.query('SELECT COUNT(*) AS n FROM character_drafts').get()).toEqual({ n: 0 });
  expect(db.query('SELECT COUNT(*) AS n FROM generations').get()).toEqual({ n: 0 });
});

test('a clean reply gives a ready proposal, and the request is the builder instruction plus the description on the writer model', async () => {
  const { db, mock } = setup();
  const run = startSheet(db, ENV, OWNER, 'A retired lighthouse keeper who secretly writes poems.');
  await ended(db, run.generationId);

  const view = draft(db, OWNER, run.draftId)!;
  expect(view.status).toBe('ready');
  expect(view.proposal).toEqual(SHEET);
  expect(view.generationId).toBe(run.generationId);

  const body = mock.requests.find((r) => r.path === '/v1/chat/completions')!.body;
  expect(body.model).toBe('writer-model');
  expect(body.temperature).toBe(0.5);
  expect(body.max_tokens).toBe(1234);
  expect(body.reasoning_effort).toBe('low');
  const messages = body.messages as { role: string; content: string }[];
  expect(messages[0]).toEqual({ role: 'system', content: BUILDER_INSTRUCTION });
  expect(messages[1]!.content).toContain('A retired lighthouse keeper who secretly writes poems.');
  expect(JSON.stringify(body)).not.toContain('chapter by chapter');
});

test('an unreadable reply keeps the raw text and has no proposal', async () => {
  const { db } = setup({ replies: [streamed('I could not do that.')] });
  const run = startSheet(db, ENV, OWNER, 'A keeper.');
  await ended(db, run.generationId);
  const view = draft(db, OWNER, run.draftId)!;
  expect(view.status).toBe('unreadable');
  expect(view.proposal).toBeNull();
  expect(view.reply).toBe('I could not do that.');
});

test('an errored run is failed with its error, and Stop keeps the description and leaves it stopped', async () => {
  const { db } = setup({ replies: [{ status: 500, json: { error: { message: 'boom' } } }, slow] });

  const failed = startSheet(db, ENV, OWNER, 'A keeper.');
  await ended(db, failed.generationId);
  const failedView = draft(db, OWNER, failed.draftId)!;
  expect(failedView.status).toBe('failed');
  expect(failedView.error).not.toBeNull();
  expect(failedView.description).toBe('A keeper.');

  const stopped = startSheet(db, ENV, OWNER, 'Another keeper.');
  await started(db, stopped.generationId);
  stopDraft(db, OWNER, stopped.draftId);
  await ended(db, stopped.generationId);
  const stoppedView = draft(db, OWNER, stopped.draftId)!;
  expect(stoppedView.status).toBe('stopped');
  expect(stoppedView.description).toBe('Another keeper.');
});

test('a run marked interrupted shows failed with the description kept (Review Focus 3)', async () => {
  const { db } = setup({ replies: [slow] });
  const run = startSheet(db, ENV, OWNER, 'A keeper.');
  await started(db, run.generationId);
  markInterrupted(db);

  const view = draft(db, OWNER, run.draftId)!;
  expect(view.status).toBe('failed');
  expect(view.error).toBe('Interrupted (server restarted)');
  expect(view.description).toBe('A keeper.');

  stopDraft(db, OWNER, run.draftId);
  await ended(db, run.generationId);
});

test('createFromDraft creates all five fields and deletes the draft; a taken or blank name is refused and the draft stays (Review Focus 2)', async () => {
  const { db } = setup();
  const first = startSheet(db, ENV, OWNER, 'A keeper.');
  await ended(db, first.generationId);
  const sheet = draft(db, OWNER, first.draftId)!.proposal!;
  const id = createFromDraft(db, OWNER, first.draftId, sheet);
  expect(characters.owned(db, OWNER, id)).toMatchObject({
    name: sheet.name,
    personality: sheet.personality,
    looks: sheet.looks,
    voice: sheet.voice,
    tags: JSON.stringify(sheet.tags),
  });
  expect(draft(db, OWNER, first.draftId)).toBeNull();

  const second = startSheet(db, ENV, OWNER, 'A second keeper.');
  await ended(db, second.generationId);
  const sheet2 = draft(db, OWNER, second.draftId)!.proposal!;

  expect(await refusal(() => createFromDraft(db, OWNER, second.draftId, { ...sheet2, name: SHEET.name }))).toMatchObject({ status: 409 });
  expect(draft(db, OWNER, second.draftId)).not.toBeNull();
  expect(await refusal(() => createFromDraft(db, OWNER, second.draftId, { ...sheet2, name: '   ' }))).toMatchObject({ status: 400 });
  expect(draft(db, OWNER, second.draftId)).not.toBeNull();

  const renamed = createFromDraft(db, OWNER, second.draftId, { ...sheet2, name: 'Iris Two' });
  expect(characters.owned(db, OWNER, renamed)!.name).toBe('Iris Two');
});

test('Draft again clears the proposal and runs; a running draft is busy and is left untouched', async () => {
  const { db } = setup({ replies: [streamed(SHEET_JSON), streamed(JSON.stringify({ ...SHEET, name: 'Iris Two' })), slow] });
  const run = startSheet(db, ENV, OWNER, 'A keeper.');
  await ended(db, run.generationId);

  const again = startSheet(db, ENV, OWNER, 'A different keeper.', run.draftId);
  const running = draft(db, OWNER, run.draftId)!;
  expect(running.status).toBe('running');
  expect(running.proposal).toBeNull();

  await ended(db, again.generationId);
  const ready = draft(db, OWNER, run.draftId)!;
  expect(ready.status).toBe('ready');
  expect(ready.proposal!.name).toBe('Iris Two');

  const busy = startSheet(db, ENV, OWNER, 'Slow keeper.', run.draftId);
  expect(await refusal(() => startSheet(db, ENV, OWNER, 'Changed description.', run.draftId))).toEqual({ status: 409, message: 'The writer is still drafting this character. Wait for it or press Stop.' });
  const untouched = draft(db, OWNER, run.draftId)!;
  expect(untouched.status).toBe('running');
  expect(untouched.description).toBe('Slow keeper.');

  stopDraft(db, OWNER, run.draftId);
  await ended(db, busy.generationId);
});

test('startExpansion carries the current sheet and note, and a second call replaces the open draft', async () => {
  const { db } = setup({ replies: [streamed(SHEET_JSON), slow] });
  const id = makeCharacter(db, 'Iris Vale', { personality: 'Old personality.', looks: 'Old looks.', voice: 'Old voice.', tags: ['gruff'] });

  const first = startExpansion(db, ENV, OWNER, id, 'Make her warmer.');
  await ended(db, first.generationId);
  const messages = JSON.parse(getGeneration(db, first.generationId)!.request_json).messages as { role: string; content: string }[];
  expect(messages[0]).toEqual({ role: 'system', content: BUILDER_INSTRUCTION });
  const user = messages[1]!.content;
  for (const part of ['Iris Vale', 'Old personality.', 'Old looks.', 'Old voice.', 'Make her warmer.', 'Return the whole sheet, keep the name']) {
    expect(user).toContain(part);
  }
  expect(draft(db, OWNER, first.draftId)!.description).toBe('Make her warmer.');

  const second = startExpansion(db, ENV, OWNER, id, 'Something else.');
  const stored = db.query('SELECT id, description FROM character_drafts WHERE character_id = ?').all(id) as { id: number; description: string }[];
  expect(stored).toHaveLength(1);
  expect(stored[0]!.description).toBe('Something else.');
  // the old draft's sheet generations are gone; only the new run's remains
  expect(db.query("SELECT id FROM generations WHERE kind = 'sheet' AND target_id = ?").all(stored[0]!.id)).toEqual([{ id: second.generationId }]);

  stopDraft(db, OWNER, second.draftId);
  await ended(db, second.generationId);
});

const PROPOSAL: Sheet = {
  name: 'Ignored Name',
  tags: ['shy', 'bold', 'new'],
  personality: 'Same personality.',
  looks: 'A weathered woman in oilskins.',
  voice: 'New voice.',
};

test('expansion lists only differing fields, compares tags as sets ignoring case, never the name (Review Focus 4)', async () => {
  const { db } = setup({ replies: [streamed(JSON.stringify(PROPOSAL))] });
  const id = makeCharacter(db, 'Iris Vale', { personality: 'Same personality.', looks: '', voice: 'Old voice.', tags: ['Shy', 'Bold'] });
  const run = startExpansion(db, ENV, OWNER, id, '');
  await ended(db, run.generationId);

  const found = expansion(db, OWNER, id)!;
  expect(found.draft.id).toBe(run.draftId);
  expect(found.fields.map((f) => f.field)).toEqual(['tags', 'looks', 'voice']);
  expect(found.fields.find((f) => f.field === 'tags')).toEqual({ field: 'tags', current: 'Shy, Bold', proposed: 'shy, bold, new', fills: false });
  expect(found.fields.find((f) => f.field === 'looks')).toMatchObject({ fills: true, current: '', proposed: PROPOSAL.looks });
  expect(found.fields.find((f) => f.field === 'voice')).toMatchObject({ fills: false, current: 'Old voice.', proposed: 'New voice.' });

  // the author changes Voice to exactly the proposed text: it is no longer shown
  characterService.saveField(db, OWNER, id, 'voice', PROPOSAL.voice);
  const after = expansion(db, OWNER, id)!;
  expect(after.fields.map((f) => f.field)).toEqual(['tags', 'looks']);
});

test('expansion returns no fields when the proposal equals the current sheet', async () => {
  const { db } = setup({ replies: [streamed(JSON.stringify(PROPOSAL))] });
  const id = makeCharacter(db, 'Iris Vale', { personality: PROPOSAL.personality, looks: PROPOSAL.looks, voice: PROPOSAL.voice, tags: ['Shy', 'Bold', 'New'] });
  const run = startExpansion(db, ENV, OWNER, id, 'anything');
  await ended(db, run.generationId);
  expect(expansion(db, OWNER, id)!.fields).toEqual([]);
});

test('applyExpansion writes only chosen proposals and deletes the draft', async () => {
  const { db } = setup({ replies: [streamed(JSON.stringify(PROPOSAL))] });
  const id = makeCharacter(db, 'Iris Vale', { personality: 'Same personality.', looks: '', voice: 'Old voice.', tags: ['Shy', 'Bold'] });
  const run = startExpansion(db, ENV, OWNER, id, '');
  await ended(db, run.generationId);

  applyExpansion(db, OWNER, run.draftId, ['looks', 'personality']);
  const row = characters.owned(db, OWNER, id)!;
  expect(row.looks).toBe(PROPOSAL.looks);
  expect(row.personality).toBe('Same personality.');
  expect(row.voice).toBe('Old voice.');
  expect(JSON.parse(row.tags)).toEqual(['Shy', 'Bold']);
  expect(draft(db, OWNER, run.draftId)).toBeNull();
});

test('openDrafts lists only new-character drafts, newest first, with their status', async () => {
  const { db } = setup();
  const id = makeCharacter(db, 'Existing');
  const opened = startExpansion(db, ENV, OWNER, id, 'note');
  await ended(db, opened.generationId);
  const first = startSheet(db, ENV, OWNER, 'First keeper.');
  await ended(db, first.generationId);
  const second = startSheet(db, ENV, OWNER, 'Second keeper.');
  await ended(db, second.generationId);

  const list = openDrafts(db, OWNER);
  expect(list.map((d) => d.id)).toEqual([second.draftId, first.draftId]);
  expect(list.map((d) => d.description)).toEqual(['Second keeper.', 'First keeper.']);
  expect(list.every((d) => d.status === 'ready')).toBe(true);
});

test('discardDraft deletes the draft and its sheet generations', async () => {
  const { db } = setup();
  const run = startSheet(db, ENV, OWNER, 'A keeper.');
  await ended(db, run.generationId);
  discardDraft(db, OWNER, run.draftId);
  expect(draft(db, OWNER, run.draftId)).toBeNull();
  expect(db.query("SELECT COUNT(*) AS n FROM generations WHERE kind = 'sheet' AND target_id = ?").get(run.draftId)).toEqual({ n: 0 });
});

test('another owner gets null or a 404 for every call', async () => {
  const { db } = setup();
  const id = makeCharacter(db, 'Iris Vale');
  const run = startSheet(db, ENV, OWNER, 'A keeper.');
  await ended(db, run.generationId);
  const sheet = draft(db, OWNER, run.draftId)!.proposal!;
  const expanded = startExpansion(db, ENV, OWNER, id, 'note');
  await ended(db, expanded.generationId);

  expect(draft(db, OTHER, run.draftId)).toBeNull();
  expect(openDrafts(db, OTHER)).toEqual([]);
  expect(expansion(db, OTHER, id)).toBeNull();
  expect(await refusal(() => startSheet(db, ENV, OTHER, 'A keeper.', run.draftId))).toMatchObject({ status: 404 });
  expect(await refusal(() => startExpansion(db, ENV, OTHER, id, 'note'))).toMatchObject({ status: 404 });
  expect(await refusal(() => createFromDraft(db, OTHER, run.draftId, sheet))).toMatchObject({ status: 404 });
  expect(await refusal(() => applyExpansion(db, OTHER, expanded.draftId, ['looks']))).toMatchObject({ status: 404 });
  expect(await refusal(() => discardDraft(db, OTHER, run.draftId))).toMatchObject({ status: 404 });
  expect(await refusal(() => stopDraft(db, OTHER, run.draftId))).toMatchObject({ status: 404 });
  expect(draft(db, OWNER, run.draftId)).not.toBeNull();
});

test('deleting the character deletes her expansion draft', async () => {
  const { db } = setup();
  const id = makeCharacter(db, 'Iris Vale');
  const run = startExpansion(db, ENV, OWNER, id, 'note');
  await ended(db, run.generationId);
  expect(draft(db, OWNER, run.draftId)).not.toBeNull();

  characterService.remove(db, OWNER, id);
  expect(draft(db, OWNER, run.draftId)).toBeNull();
  expect(db.query('SELECT COUNT(*) AS n FROM character_drafts WHERE character_id = ?').get(id)).toEqual({ n: 0 });
});
