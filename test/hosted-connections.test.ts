import { openAccounts } from '../src/lib/server/hosted/accounts';
import { afterAll, afterEach, expect, setDefaultTimeout, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROVIDERS, providersFor } from '../src/lib/connections/providers';
import { loadConfig, type Config } from '../src/lib/server/config';
import { createData } from '../src/lib/server/data';
import { openDb } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import { dataEnv, userRuntime } from '../src/lib/server/hosted/runtimes';
import { writerSettings } from '../src/lib/server/models/settings';
import { stories } from '../src/lib/server/stories/repo';
import { NOT_ALLOWED_TEXT, cachedModels, forgetModels, outboundPolicy, setOutboundPolicy } from '../src/lib/server/policy/outbound';
import { startMockOpenAI } from './helpers/mock-openai';
import { closeAccounts } from './helpers/close-accounts';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';

const accounts = openAccounts(':memory:');
afterAll(() => closeAccounts(accounts));

setDefaultTimeout(20_000);

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const ENV_REFUSED = 'API keys from environment variables are not available here.';
const TOO_MANY = 'Too many connection tests for now. Try again in an hour.';

/** A hosted config over a fresh temp data directory, with extra variables. */
function hostedConfig(extra: Record<string, string> = {}): Config {
  const dataDir = mkdtempSync(join(tmpdir(), 'oq-connections-'));
  return loadConfig({ OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: dataDir, OPENQUIRE_ORIGIN: 'https://openquire.test', OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV, ...extra });
}

/** A fresh valid user id: 20 characters of a-z0-9. */
function newId(): string {
  let id = '';
  while (id.length < 20) id += Math.random().toString(36).slice(2);
  return id.slice(0, 20);
}

/** A mock provider offering one model. */
function mock() {
  const m = startMockOpenAI({ models: [{ id: 'mock-model' }], chat: () => ({ status: 200, json: { choices: [{ message: { content: 'pong' } }] } }) });
  stops.push(m.stop);
  return { ...m, hostPort: new URL(m.url).host };
}

/** The refusal a promise ends in. */
async function refusal(p: Promise<unknown>): Promise<{ message: string; status: number }> {
  const e = await p.then(
    () => null,
    (err) => err,
  );
  expect(e).toBeInstanceOf(UserError);
  return { message: (e as UserError).message, status: (e as UserError).status };
}

test('hosted: saving refuses addresses that fail the rule and keys from environment variables; nothing is saved', async () => {
  const rt = userRuntime(hostedConfig(), newId(), 'u@example.org', accounts);
  for (const baseUrl of [
    'http://10.0.0.5/v1',
    'https://127.0.0.1/v1',
    'http://localhost:11434/v1',
    'https://2130706433/v1',
    'https://[::ffff:127.0.0.1]/v1',
    'https://user:pass@api.example.test/v1',
    'https://api.example.test:8443/v1',
    'http://api.example.test/v1',
  ]) {
    expect({ baseUrl, ...(await refusal(rt.data.connections.save({ name: 'X', baseUrl, apiKey: 'k' }))) }).toEqual({ baseUrl, message: NOT_ALLOWED_TEXT, status: 400 });
  }
  expect(await refusal(rt.data.connections.save({ name: 'X', baseUrl: 'https://api.example.test/v1', apiKeyEnv: 'OPENQUIRE_MASTER_KEY' }))).toEqual({ message: ENV_REFUSED, status: 400 });
  expect(await rt.data.connections.list()).toEqual([]);
});

test('hosted: a public https address saves (the lookup waits for request time)', async () => {
  const rt = userRuntime(hostedConfig(), newId(), 'u@example.org', accounts);
  const resolve = spyOn(outboundPolicy(rt.db)!, 'resolve');
  const id = await rt.data.connections.save({ name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-1' });
  expect((await rt.data.connections.get(id))!.base_url).toBe('https://openrouter.ai/api/v1');
  expect(resolve).not.toHaveBeenCalled();
});

test('hosted: a saved name that later resolves to 127.0.0.1 or 169.254.169.254 fails at request time, nothing sent', async () => {
  const rt = userRuntime(hostedConfig(), newId(), 'u@example.org', accounts);
  const id = await rt.data.connections.save({ name: 'Shifty', baseUrl: 'https://shifty.example.test/v1', apiKey: 'sk-1' });
  const fetchSpy = spyOn(globalThis, 'fetch');
  try {
    for (const ip of ['127.0.0.1', '169.254.169.254']) {
      setOutboundPolicy(rt.db, { allow: [], resolve: async () => [ip] });
      const verdict = await rt.data.connections.test(id);
      expect(verdict.status).toBe('failing');
      if (verdict.status === 'failing') expect(verdict.failure.message).toBe(`Shifty: ${NOT_ALLOWED_TEXT}`);
      const models = await rt.data.connections.models(id);
      expect(models).toEqual({ models: [], warning: `Shifty: ${NOT_ALLOWED_TEXT}` });
      expect(await refusal(rt.data.connections.testModel(id, 'm'))).toEqual({ message: `Shifty: ${NOT_ALLOWED_TEXT}`, status: 502 });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    fetchSpy.mockRestore();
  }
});

test('hosted: the test allow list lets the mock provider through', async () => {
  const m = mock();
  const rt = userRuntime(hostedConfig({ OPENQUIRE_TEST_ALLOW_OUTBOUND: `example.test:443, ${m.hostPort}` }), newId(), 'u@example.org', accounts);
  expect(outboundPolicy(rt.db)!.allow).toEqual(['example.test:443', m.hostPort]);
  const { verdict } = await rt.data.connections.saveAndTest({ name: 'Mock', baseUrl: m.url, apiKey: 'sk-test' });
  expect(verdict.status).toBe('works');
});

test('hosted: only the explicit tests (Save and test, Test again, Try a model) count against the hourly limit', async () => {
  const m = mock();
  const rt = userRuntime(hostedConfig({ OPENQUIRE_TEST_ALLOW_OUTBOUND: m.hostPort, OPENQUIRE_LIMIT_CONNECTION_TESTS_PER_HOUR: '3' }), newId(), 'u@example.org', accounts);
  const { id, verdict } = await rt.data.connections.saveAndTest({ name: 'Mock', baseUrl: m.url, apiKey: 'sk-test' });
  expect(verdict.status).toBe('works');
  expect((await rt.data.connections.test(id)).status).toBe('works');
  expect((await rt.data.connections.testModel(id, 'mock-model')).content).toBe('pong');
  const sent = m.requests.length;
  expect(await refusal(rt.data.connections.test(id))).toEqual({ message: TOO_MANY, status: 429 });
  expect(await refusal(rt.data.connections.testModel(id, 'mock-model'))).toEqual({ message: TOO_MANY, status: 429 });
  // a save-and-test over the limit is refused before anything is saved
  expect(await refusal(rt.data.connections.saveAndTest({ name: 'Mock 2', baseUrl: m.url, apiKey: 'sk-test' }))).toEqual({ message: TOO_MANY, status: 429 });
  expect((await rt.data.connections.list()).map((c) => c.name)).toEqual(['Mock']);
  expect(m.requests.length).toBe(sent);
  // the stored status is not touched by a refused test
  expect((await rt.data.connections.status(id))!.status).toBe('works');
  // model lists are not held back by the test limit (here the list the last test fetched is kept)
  expect((await rt.data.connections.models(id)).models.map((x) => x.id)).toEqual(['mock-model']);
  forgetModels(rt.db, id);
  expect((await rt.data.connections.models(id)).models.map((x) => x.id)).toEqual(['mock-model']);
  expect(m.requests.length).toBe(sent + 1);
});

test('hosted: the test limit is 10 an hour by default, per user', async () => {
  const m = mock();
  const config = hostedConfig({ OPENQUIRE_TEST_ALLOW_OUTBOUND: m.hostPort });
  expect(config.hosted!.connectionTestsPerHour).toBe(10);
  const a = userRuntime(config, newId(), 'u@example.org', accounts);
  const b = userRuntime(config, newId(), 'u@example.org', accounts);
  const id = await a.data.connections.save({ name: 'Mock', baseUrl: m.url });
  for (let i = 0; i < 10; i++) expect((await a.data.connections.test(id)).status).toBe('works');
  expect(await refusal(a.data.connections.test(id))).toEqual({ message: TOO_MANY, status: 429 });
  const idB = await b.data.connections.save({ name: 'Mock', baseUrl: m.url });
  expect((await b.data.connections.test(idB)).status).toBe('works');
});

test('hosted: a model list is kept per connection and dropped when the connection is saved or deleted', async () => {
  const m = mock();
  const rt = userRuntime(hostedConfig({ OPENQUIRE_TEST_ALLOW_OUTBOUND: m.hostPort }), newId(), 'u@example.org', accounts);
  const lists = () => m.requests.filter((r) => r.path === '/v1/models').length;
  const id = await rt.data.connections.save({ name: 'Mock', baseUrl: m.url });
  const other = await rt.data.connections.save({ name: 'Other', baseUrl: m.url });
  expect((await rt.data.connections.models(id)).models.map((x) => x.id)).toEqual(['mock-model']);
  expect((await rt.data.connections.models(id)).models.map((x) => x.id)).toEqual(['mock-model']);
  expect(lists()).toBe(1);
  await rt.data.connections.models(other);
  expect(lists()).toBe(2);
  // saving the connection drops its list; the other one keeps its own
  await rt.data.connections.save({ id: String(id), name: 'Mock', baseUrl: m.url });
  await rt.data.connections.models(id);
  await rt.data.connections.models(other);
  expect(lists()).toBe(3);
  expect(cachedModels(rt.db, id)).not.toBeNull();
  await rt.data.connections.remove(id);
  expect(cachedModels(rt.db, id)).toBeNull();
  expect(cachedModels(rt.db, other)).not.toBeNull();
  // a failed list is not kept
  setOutboundPolicy(rt.db, { allow: [], resolve: async () => [] });
  const third = await rt.data.connections.save({ name: 'Third', baseUrl: 'https://third.example.test/v1' });
  expect((await rt.data.connections.models(third)).warning).toBe(`Third: ${NOT_ALLOWED_TEXT}`);
  expect(cachedModels(rt.db, third)).toBeNull();
});

test('hosted: model-list fetches have their own cap of 60 an hour, apart from the test limit', async () => {
  const m = mock();
  const rt = userRuntime(hostedConfig({ OPENQUIRE_TEST_ALLOW_OUTBOUND: m.hostPort }), newId(), 'u@example.org', accounts);
  const id = await rt.data.connections.save({ name: 'Mock', baseUrl: m.url });
  for (let i = 0; i < 60; i++) {
    forgetModels(rt.db, id);
    expect((await rt.data.connections.models(id)).models.length).toBe(1);
  }
  forgetModels(rt.db, id);
  expect(await rt.data.connections.models(id)).toEqual({ models: [], warning: TOO_MANY });
  expect(m.requests.length).toBe(60);
  // the explicit tests still have their 10, and a test refills the list
  expect((await rt.data.connections.test(id)).status).toBe('works');
  expect((await rt.data.connections.models(id)).models.length).toBe(1);
});

test('hosted: a stored row naming an environment variable is refused at request time; the environment is never read', async () => {
  const m = mock();
  const saved = process.env.OPENQUIRE_MASTER_KEY;
  process.env.OPENQUIRE_MASTER_KEY = 'master-secret-from-the-process';
  try {
    const rt = userRuntime(hostedConfig({ OPENQUIRE_TEST_ALLOW_OUTBOUND: m.hostPort }), newId(), 'u@example.org', accounts);
    const id = Number(
      rt.db.query("INSERT INTO connections (name, base_url, api_key, api_key_env) VALUES ('Old', ?, NULL, 'OPENQUIRE_MASTER_KEY')").run(m.url).lastInsertRowid,
    );
    const refused = `Old: ${ENV_REFUSED}`;
    expect(await rt.data.connections.models(id)).toEqual({ models: [], warning: refused });
    const verdict = await rt.data.connections.test(id);
    expect(verdict.status === 'failing' && verdict.failure.message).toBe(refused);
    expect(await refusal(rt.data.connections.testModel(id, 'm'))).toEqual({ message: refused, status: 502 });
    writerSettings.update(rt.db, writerSettings.global(rt.db).id, { connection_id: id, model: 'mock-model' });
    const storyId = stories.create(rt.db, 1, { title: 'S', newCharacters: ['Mara'] });
    const threadId = (rt.db.query('SELECT id FROM threads WHERE story_id = ?').get(storyId) as { id: number }).id;
    const err = await rt.data.workbench.generate(threadId, 'Write.').catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err.message)).toContain(ENV_REFUSED);
    expect(m.requests).toEqual([]);
  } finally {
    if (saved === undefined) delete process.env.OPENQUIRE_MASTER_KEY;
    else process.env.OPENQUIRE_MASTER_KEY = saved;
  }
});

test('hosted: the data layer gets only OPENQUIRE_STARTERS from the environment, never OPENQUIRE_MASTER_KEY', async () => {
  expect(dataEnv({ OPENQUIRE_MASTER_KEY: 'x', OPENQUIRE_STARTERS: 'general', HOME: '/h', OPENAI_API_KEY: 'k' })).toEqual({ OPENQUIRE_STARTERS: 'general' });
  const m = mock();
  const saved = process.env.OPENQUIRE_MASTER_KEY;
  process.env.OPENQUIRE_MASTER_KEY = 'master-secret-from-the-process';
  try {
    const rt = userRuntime(hostedConfig({ OPENQUIRE_TEST_ALLOW_OUTBOUND: m.hostPort }), newId(), 'u@example.org', accounts);
    const id = Number(
      rt.db.query("INSERT INTO connections (name, base_url, api_key, api_key_env) VALUES ('Old', ?, NULL, 'OPENQUIRE_MASTER_KEY')").run(m.url).lastInsertRowid,
    );
    // with the request-time refusal taken away, the data layer still cannot see the variable
    setOutboundPolicy(rt.db, null);
    const verdict = await rt.data.connections.test(id);
    expect(verdict.status === 'failing' && verdict.failure.message).toBe('Old: environment variable OPENQUIRE_MASTER_KEY is not set');
    expect(m.requests).toEqual([]);
  } finally {
    if (saved === undefined) delete process.env.OPENQUIRE_MASTER_KEY;
    else process.env.OPENQUIRE_MASTER_KEY = saved;
  }
});

test('local: an http://localhost connection and a key from an environment variable save and work, with no test limit', async () => {
  const m = mock();
  const db = openDb(':memory:');
  expect(outboundPolicy(db)).toBeNull();
  const data = createData(db, { MOCK_KEY: 'sk-env' });
  const id = await data.connections.save({ name: 'Local', baseUrl: m.url.replace('127.0.0.1', 'localhost'), apiKeyEnv: 'MOCK_KEY' });
  for (let i = 0; i < 12; i++) expect((await data.connections.test(id)).status).toBe('works');
  const before = m.requests.length;
  expect((await data.connections.models(id)).models.map((x) => x.id)).toEqual(['mock-model']);
  expect((await data.connections.models(id)).models.map((x) => x.id)).toEqual(['mock-model']);
  expect(m.requests.length).toBe(before + 2); // no cache locally
  expect(m.requests.at(-1)!.headers.authorization).toBe('Bearer sk-env');
  const local = await data.connections.save({ name: 'Ten', baseUrl: 'http://10.0.0.5/v1' });
  expect(local).toBeGreaterThan(0);
});

test('the add-connection choices: no Local server in hosted mode, all four locally', () => {
  expect(providersFor(true).map((p) => p.id)).toEqual(['openrouter', 'openai', 'other']);
  expect(providersFor(true).find((p) => p.id === 'other')!.help).toContain('https');
  expect(providersFor(false)).toEqual(PROVIDERS);
});

test('the hosted settings: the allow list and the limit are read, bad values stop the start', () => {
  expect(hostedConfig().hosted!.allowOutbound).toEqual([]);
  expect(hostedConfig({ OPENQUIRE_TEST_ALLOW_OUTBOUND: '127.0.0.1:4398' }).hosted!.allowOutbound).toEqual(['127.0.0.1:4398']);
  expect(hostedConfig({ OPENQUIRE_LIMIT_CONNECTION_TESTS_PER_HOUR: '3' }).hosted!.connectionTestsPerHour).toBe(3);
  for (const bad of ['127.0.0.1', 'http://127.0.0.1:4398', '127.0.0.1:x']) {
    expect(() => hostedConfig({ OPENQUIRE_TEST_ALLOW_OUTBOUND: bad })).toThrow('OPENQUIRE_TEST_ALLOW_OUTBOUND');
  }
  for (const bad of ['x', '-1', '0', '1.5']) {
    expect(() => hostedConfig({ OPENQUIRE_LIMIT_CONNECTION_TESTS_PER_HOUR: bad })).toThrow('OPENQUIRE_LIMIT_CONNECTION_TESTS_PER_HOUR');
  }
});
