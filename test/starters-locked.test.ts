import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { connections } from '../src/lib/server/connections/repo';
import { createData } from '../src/lib/server/data';
import { UserError } from '../src/lib/server/errors';
import { setTrial, type TrialPolicy } from '../src/lib/server/policy/trial';
import { STARTERS } from '../src/lib/server/starters/index';
import { testDb } from './helpers/db';

const LOCKED = 'Not available on the free trial. Add your own API key to unlock.';
const mature = STARTERS.find((s) => s.rating === 'mature')!;
const general = STARTERS.find((s) => s.rating === 'general')!;
/** A WebP signature: enough for the picture type check. */
const PORTRAIT = { mime: 'image/webp', bytes: new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ') };

/** A hosted policy with no trial configured: what a hosted user database always carries. */
const HOSTED: TrialPolicy = {
  conn: null,
  model: '',
  editorModel: '',
  reasoningEffort: 'off',
  maxTokens: { brainstorm: 0, chapter: 0, check: 0 },
  inputTokens: 0,
  state: () => ({ brainstorm: 'off', chapter: 'off', check: 'off' }),
  begin: () => {
    throw new Error('no trial');
  },
  finish: () => {},
};

/**
 * A user database, hosted (with the policy) or local, and its facade.
 * @param hosted whether the database is a hosted user's
 * @param env the facade's environment
 */
function setup(hosted: boolean, env: Record<string, string> = {}): { db: Database; data: ReturnType<typeof createData> } {
  const db = testDb();
  if (hosted) setTrial(db, HOSTED);
  return { db, data: createData(db, env) };
}

test('hosted without a connection: every starter is listed, the mature ones locked with no sheet text', async () => {
  const envs: Record<string, string>[] = [{}, { OPENQUIRE_STARTERS: 'general' }];
  for (const env of envs) {
    const { data } = setup(true, env);
    const cards = await data.characters.starters(1);
    expect(cards).toHaveLength(STARTERS.length);
    const m = cards.find((c) => c.slug === mature.slug)!;
    expect(m).toMatchObject({ locked: true, name: mature.name, line: mature.line, tags: mature.tags, personality: '', looks: '', voice: '', sample: '' });
    const g = cards.find((c) => c.slug === general.slug)!;
    expect(g).toMatchObject({ locked: false, personality: general.personality, sample: general.sample });
    expect(cards.filter((c) => c.locked).every((c) => c.rating === 'mature')).toBe(true);
    // the portrait is still served for the card
    expect(await data.characters.starterOffered(mature.slug)).toBe(true);
  }
});

test('hosted with a connection of its own: nothing is locked', async () => {
  const { db, data } = setup(true, { OPENQUIRE_STARTERS: 'general' });
  connections.save(db, { name: 'Mine', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-own' });
  const cards = await data.characters.starters(1);
  expect(cards).toHaveLength(STARTERS.length);
  expect(cards.some((c) => c.locked)).toBe(false);
  expect(cards.find((c) => c.slug === mature.slug)!.personality).toBe(mature.personality);
});

test('local mode is unchanged: general hides the mature ones, else all are offered; nothing is locked', async () => {
  const general = await setup(false, { OPENQUIRE_STARTERS: 'general' }).data.characters.starters(1);
  expect(general.some((c) => c.rating === 'mature')).toBe(false);
  expect(general.some((c) => c.locked)).toBe(false);
  const all = await setup(false).data.characters.starters(1);
  expect(all).toHaveLength(STARTERS.length);
  expect(all.some((c) => c.locked)).toBe(false);
});

test('adding a locked starter is refused with the sentence (409) and adds nothing; with a connection it is added', async () => {
  const { db, data } = setup(true, { OPENQUIRE_STARTERS: 'general' });
  const e = await data.characters.addStarter(1, mature.slug, PORTRAIT).catch((err) => err);
  expect(e).toBeInstanceOf(UserError);
  expect(e.message).toBe(LOCKED);
  expect(e.status).toBe(409);
  expect(await data.characters.list(1)).toHaveLength(0);
  // a general one is fine on the trial
  expect(await data.characters.addStarter(1, general.slug, PORTRAIT)).toBeGreaterThan(0);
  connections.save(db, { name: 'Mine', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-own' });
  const id = await data.characters.addStarter(1, mature.slug, PORTRAIT);
  expect((await data.characters.get(1, id!))?.name).toBe(mature.name);
});
