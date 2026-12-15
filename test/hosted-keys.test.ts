import { openAccounts } from '../src/lib/server/hosted/accounts';
import { afterAll, afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type Config } from '../src/lib/server/config';
import { createData } from '../src/lib/server/data';
import { openDb } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import { userRuntime } from '../src/lib/server/hosted/runtimes';
import { maskKey } from '../src/lib/server/connections/repo';
import { writerSettings } from '../src/lib/server/models/settings';
import { keyCodec } from '../src/lib/server/policy/keys';
import { stories } from '../src/lib/server/stories/repo';
import { closeAccounts } from './helpers/close-accounts';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';
import { startMockOpenAI } from './helpers/mock-openai';

const accounts = openAccounts(':memory:');
afterAll(() => closeAccounts(accounts));

setDefaultTimeout(20_000);

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const KEY = 'sk-plaintext-SECRET-0123456789';
const UNREADABLE = "This connection's key could not be read. Enter it again.";

/** A mock provider offering one model, and its host:port. */
function mock() {
  const m = startMockOpenAI({ models: [{ id: 'mock-model' }], chat: () => ({ status: 200, json: { choices: [{ message: { content: 'pong' } }] } }) });
  stops.push(m.stop);
  return { ...m, hostPort: new URL(m.url).host };
}

/** A hosted config over a fresh temp data directory that lets the mock through. */
function hostedConfig(hostPort: string): Config {
  const dataDir = mkdtempSync(join(tmpdir(), 'oq-keys-'));
  return loadConfig({ OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: dataDir, OPENQUIRE_ORIGIN: 'https://openquire.test', OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV, OPENQUIRE_TEST_ALLOW_OUTBOUND: hostPort });
}

/** A fresh valid user id: 20 characters of a-z0-9. */
function newId(): string {
  let id = '';
  while (id.length < 20) id += Math.random().toString(36).slice(2);
  return id.slice(0, 20);
}

/** Every file in a user's directory (the database, its WAL and shared memory), joined as text. */
function rawFiles(dir: string): string {
  return readdirSync(dir)
    .map((f) => readFileSync(join(dir, f)).toString('latin1'))
    .join('\n');
}

test('hosted: a saved key is stored sealed (row and raw files hold no plaintext) and sent with the right Authorization', async () => {
  const m = mock();
  const config = hostedConfig(m.hostPort);
  const userId = newId();
  const rt = userRuntime(config, userId, 'u@example.org', accounts);
  expect(config.hosted!.masterKey).toEqual(Buffer.from(TEST_MASTER_KEY, 'base64'));
  expect(keyCodec(rt.db)).not.toBeNull();
  const { id, verdict } = await rt.data.connections.saveAndTest({ name: 'Mock', baseUrl: m.url, apiKey: KEY });
  expect(verdict.status).toBe('works');
  const stored = (rt.db.query('SELECT api_key FROM connections WHERE id = ?').get(id) as { api_key: string }).api_key;
  expect(stored).toMatch(/^enc:v1:/);
  expect(stored).not.toContain(KEY);
  expect((await rt.data.connections.get(id))!.api_key).not.toContain(KEY);
  expect(rawFiles(join(config.hosted!.dataDir, 'users', userId))).not.toContain(KEY);
  expect(m.requests.at(-1)!.headers.authorization).toBe(`Bearer ${KEY}`);
  expect((await rt.data.connections.testModel(id, 'mock-model')).content).toBe('pong');
  expect(m.requests.at(-1)!.headers.authorization).toBe(`Bearer ${KEY}`);
  // the masked display shows the real key's ends
  expect((await rt.data.connections.list())[0]!.maskedKey).toBe(maskKey(KEY));
  expect(maskKey(KEY).endsWith('6789')).toBe(true);
  // saving again with a blank key keeps the sealed key
  await rt.data.connections.save({ id: String(id), name: 'Mock', baseUrl: m.url, apiKey: '' });
  expect((rt.db.query('SELECT api_key FROM connections WHERE id = ?').get(id) as { api_key: string }).api_key).toBe(stored);
  expect((await rt.data.connections.test(id)).status).toBe('works');
  expect(m.requests.at(-1)!.headers.authorization).toBe(`Bearer ${KEY}`);
});

test("hosted: a plaintext row, or a key sealed for another user, is refused and never sent", async () => {
  const m = mock();
  const config = hostedConfig(m.hostPort);
  const a = userRuntime(config, newId(), 'u@example.org', accounts);
  const b = userRuntime(config, newId(), 'u@example.org', accounts);
  const idA = await a.data.connections.save({ name: 'Mine', baseUrl: m.url, apiKey: KEY });
  const sealedForA = (a.db.query('SELECT api_key FROM connections WHERE id = ?').get(idA) as { api_key: string }).api_key;
  for (const [name, value] of [['Old', KEY], ['Copied', sealedForA]] as const) {
    const id = Number(b.db.query('INSERT INTO connections (name, base_url, api_key) VALUES (?, ?, ?)').run(name, m.url, value).lastInsertRowid);
    const refused = `${name}: ${UNREADABLE}`;
    const verdict = await b.data.connections.test(id);
    expect(verdict.status === 'failing' && verdict.failure.message).toBe(refused);
    expect(await b.data.connections.models(id)).toEqual({ models: [], warning: refused });
    const err = await b.data.connections.testModel(id, 'm').catch((e) => e);
    expect(err).toBeInstanceOf(UserError);
    expect({ message: err.message, status: err.status }).toEqual({ message: refused, status: 502 });
    // the masked display shows nothing of it
    expect((await b.data.connections.list()).find((c) => c.name === name)!.maskedKey).toBe('••••');
    writerSettings.update(b.db, writerSettings.global(b.db).id, { connection_id: id, model: 'mock-model' });
    const storyId = stories.create(b.db, 1, { title: `S ${name}`, newCharacters: ['Mara'] });
    const threadId = (b.db.query('SELECT id FROM threads WHERE story_id = ?').get(storyId) as { id: number }).id;
    const gen = await b.data.workbench.generate(threadId, 'Write.').catch((e) => e);
    expect(gen).toBeInstanceOf(Error);
    expect(String(gen.message)).toContain(UNREADABLE);
  }
  expect(m.requests).toEqual([]);
});

test('local: a key is stored as typed and sent as today', async () => {
  const m = mock();
  const db = openDb(':memory:');
  expect(keyCodec(db)).toBeNull();
  const data = createData(db, {});
  const id = await data.connections.save({ name: 'Local', baseUrl: m.url, apiKey: KEY });
  expect((db.query('SELECT api_key FROM connections WHERE id = ?').get(id) as { api_key: string }).api_key).toBe(KEY);
  expect((await data.connections.test(id)).status).toBe('works');
  expect(m.requests.at(-1)!.headers.authorization).toBe(`Bearer ${KEY}`);
  expect((await data.connections.list())[0]!.maskedKey).toBe(maskKey(KEY));
});

test('hosted: the start stops without a master key, with both, or with one of the wrong length', () => {
  const base = { OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: '/d', OPENQUIRE_ORIGIN: 'https://x.test' };
  expect(() => loadConfig(base)).toThrow('Hosted mode needs OPENQUIRE_MASTER_KEY or OPENQUIRE_MASTER_KEY_FILE');
  expect(() => loadConfig({ ...base, OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV, OPENQUIRE_MASTER_KEY_FILE: '/k' })).toThrow('Set only one of');
  expect(() => loadConfig({ ...base, OPENQUIRE_MASTER_KEY: Buffer.alloc(24).toString('base64') })).toThrow('exactly 32 bytes (got 24)');
  // local mode never asks for one
  expect(loadConfig({ HOME: '/h' }).hosted).toBeNull();
});
