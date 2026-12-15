import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { connections } from '../src/lib/server/connections/repo';
import { DEFAULT_WRITER_PROMPT as DB_WRITER_PROMPT, LOCAL_OWNER_ID } from '../src/lib/server/db';
import { UserError, toUserError } from '../src/lib/server/errors';
import { DEFAULT_WRITER_PROMPT, NotConfiguredError, editorSettings, modelSettings, resolveModel, writerSettings, type Role } from '../src/lib/server/models/settings';
import { DEFAULT_EDITOR_PROMPT } from '../src/lib/server/review/prompts';
import { saveEditorSettings, saveWriterSettings } from '../src/lib/server/services';
import { stories } from '../src/lib/server/stories/repo';
import { testDb } from './helpers/db';
import { startMockOpenAI } from './helpers/mock-openai';

setDefaultTimeout(20_000);

const OWNER = LOCAL_OWNER_ID;
const ENV: Record<string, string | undefined> = {};
const ROLES: Role[] = ['editor', 'writer'];

const DEFAULTS: Record<Role, { temperature: number; max_tokens: number; prompt: string }> = {
  editor: { temperature: 0.2, max_tokens: 8000, prompt: DEFAULT_EDITOR_PROMPT },
  writer: { temperature: 0.8, max_tokens: 24000, prompt: DEFAULT_WRITER_PROMPT },
};
const SAVE = { editor: saveEditorSettings, writer: saveWriterSettings };

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});
function mock(opts: Parameters<typeof startMockOpenAI>[0] = {}) {
  const m = startMockOpenAI(opts);
  stops.push(m.stop);
  return m;
}

/** A fresh database with one story. */
function setup() {
  const db = testDb();
  const sid = stories.create(db, OWNER, { title: 'T', newCharacters: ['Mara'] });
  return { db, sid };
}

const form = (extra: Record<string, string>) => ({ temperature: '0.2', max_tokens: '8000', reasoning_effort: 'medium', prompt: 'P', ...extra });

test('the live writer prompt equals the one frozen in db.ts', () => {
  expect(DEFAULT_WRITER_PROMPT).toBe(DB_WRITER_PROMPT);
});

for (const role of ROLES) {
  const api = modelSettings(role);

  test(`${role}: global creates the row once, with the role's default prompt and parameters`, () => {
    const { db } = setup();
    const g = api.global(db);
    expect([g.role, g.story_id, g.connection_id, g.model, g.temperature, g.max_tokens, g.reasoning_effort, g.context_length]).toEqual([role, null, null, null, DEFAULTS[role].temperature, DEFAULTS[role].max_tokens, 'medium', null]);
    expect(g.prompt).toBe(DEFAULTS[role].prompt);
    expect(api.global(db).id).toBe(g.id);
    expect((db.query('SELECT COUNT(*) AS n FROM model_settings WHERE role = ?').get(role) as { n: number }).n).toBe(1);
  });

  test(`${role}: effective is the global row without an override and the story row with one`, () => {
    const { db, sid } = setup();
    const g = api.global(db);
    expect(api.override(db, sid)).toBeNull();
    expect(api.effective(db, sid).id).toBe(g.id);
    api.setOverride(db, sid, true);
    const o = api.override(db, sid)!;
    expect(o.id).not.toBe(g.id);
    expect(api.effective(db, sid).id).toBe(o.id);
  });

  test(`${role}: setOverride(on) copies every value, (off) deletes, deleting the story deletes the row`, () => {
    const { db, sid } = setup();
    const cid = connections.save(db, { name: 'C', baseUrl: 'http://127.0.0.1:1/v1' });
    const g = api.global(db);
    api.update(db, g.id, { connection_id: cid, model: 'm', temperature: 0.7, max_tokens: 123, reasoning_effort: 'high', context_length: 4000, prompt: 'Custom' });
    api.setOverride(db, sid, true);
    const { id, story_id, ...copy } = api.override(db, sid)!;
    const { id: _gid, story_id: _gs, ...gv } = api.global(db);
    expect(story_id).toBe(sid);
    expect(copy).toEqual(gv);
    expect(id).not.toBe(g.id);
    api.setOverride(db, sid, true);
    expect(api.override(db, sid)!.id).toBe(id);
    api.setOverride(db, sid, false);
    expect(api.override(db, sid)).toBeNull();
    api.setOverride(db, sid, true);
    db.query('DELETE FROM stories WHERE id = ?').run(sid);
    expect((db.query('SELECT COUNT(*) AS n FROM model_settings WHERE story_id IS NOT NULL').get() as { n: number }).n).toBe(0);
  });

  test(`${role}: resolveModel throws without a connection or a model, and returns a Conn otherwise`, () => {
    const { db, sid } = setup();
    const g = api.global(db);
    expect(() => resolveModel(role, db, sid, ENV)).toThrow(NotConfiguredError);
    const cid = connections.save(db, { name: 'C', baseUrl: 'http://127.0.0.1:1/v1' });
    api.update(db, g.id, { connection_id: cid });
    expect(() => resolveModel(role, db, sid, ENV)).toThrow(NotConfiguredError);
    api.update(db, g.id, { model: 'm' });
    const r = resolveModel(role, db, sid, ENV);
    expect(r.settings.model).toBe('m');
    expect(r.conn.baseUrl).toBe('http://127.0.0.1:1/v1');
    // An override that is not configured refuses even though the global one is.
    api.setOverride(db, sid, true);
    api.update(db, api.override(db, sid)!.id, { model: null });
    try {
      resolveModel(role, db, sid, ENV);
      throw new Error('expected a throw');
    } catch (e) {
      expect(e).toBeInstanceOf(NotConfiguredError);
      expect((e as NotConfiguredError).overridden).toBe(true);
    }
  });

  test(`${role}: save refuses a blank max_tokens naming the field, and fills the context length from the model list`, async () => {
    const m = mock({ models: [{ id: 'm', context_length: 131072 }] });
    const { db, sid } = setup();
    const cid = connections.save(db, { name: 'Mock', baseUrl: m.url });
    try {
      await SAVE[role](db, ENV, OWNER, null, form({ max_tokens: '' }));
      throw new Error('expected a refusal');
    } catch (e) {
      expect(e).toBeInstanceOf(UserError);
      expect([(e as UserError).status, (e as UserError).message, (e as UserError).extra?.field]).toEqual([400, 'Max output tokens must be a positive whole number.', 'max_tokens']);
    }
    const saved = await SAVE[role](db, ENV, OWNER, null, form({ connection_id: String(cid), model: 'm', prompt: 'Be brief' }));
    expect(saved.settings.context_length).toBe(131072);
    expect(saved.settings.prompt).toBe('Be brief');
    expect(saved.models.map((x) => x.id)).toEqual(['m']);
    expect(api.global(db).model).toBe('m');
    // The story's own row is saved only when it exists.
    api.setOverride(db, sid, true);
    const own = await SAVE[role](db, ENV, OWNER, sid, form({ connection_id: String(cid), model: 'm', temperature: '0.5' }));
    expect(own.settings.story_id).toBe(sid);
    expect(api.override(db, sid)!.temperature).toBe(0.5);
    expect(api.global(db).temperature).toBe(0.2);
  });

  test(`${role}: save refuses a story without an override and a story that is not the owner's`, async () => {
    const { db, sid } = setup();
    const noOverride = await SAVE[role](db, ENV, OWNER, sid, form({})).catch((e) => e);
    expect(noOverride).toBeInstanceOf(UserError);
    expect(noOverride.status).toBe(404);
    const other = await SAVE[role](db, ENV, OWNER + 1, sid, form({})).catch((e) => e);
    expect(other.status).toBe(404);
  });
}

test('toUserError gives the editor and writer links, global and per story', () => {
  const cases: [{ role: Role; storyId: number; overridden: boolean }, string, { href: string; label: string }][] = [
    [{ role: 'editor', storyId: 5, overridden: false }, 'Set a connection and model for the editor first', { href: '/settings/editor', label: 'open the editor settings' }],
    [{ role: 'editor', storyId: 5, overridden: true }, 'Set a connection and model for the editor first', { href: '/stories/5/editor', label: "open this story's editor settings" }],
    [{ role: 'writer', storyId: 5, overridden: false }, 'Set a connection and model for the writer first', { href: '/settings/writer', label: 'open the writer settings' }],
    [{ role: 'writer', storyId: 5, overridden: true }, 'Set a connection and model for the writer first', { href: '/stories/5/writer', label: "open this story's writer settings" }],
  ];
  for (const [input, message, link] of cases) {
    const e = toUserError(new NotConfiguredError(input.role, input.storyId, input.overridden))!;
    expect([e.status, e.message, e.extra?.link]).toEqual([400, message, link]);
  }
});

test('the editor and writer settings do not touch each other', () => {
  const { db, sid } = setup();
  editorSettings.update(db, editorSettings.global(db).id, { model: 'editor-model' });
  writerSettings.update(db, writerSettings.global(db).id, { model: 'writer-model' });
  expect(editorSettings.effective(db, sid).model).toBe('editor-model');
  expect(writerSettings.effective(db, sid).model).toBe('writer-model');
});
