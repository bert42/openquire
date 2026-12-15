import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/lib/server/db';
import { stories } from '../src/lib/server/stories/repo';
import { threads } from '../src/lib/server/workbench/threads';
import { runtime } from '../src/lib/server/runtime';

const dir = mkdtempSync(join(tmpdir(), 'openquire-runtime-'));
const KEY = Symbol.for('openquire.runtime');
const savedDb = process.env.OPENQUIRE_DB;
afterAll(() => {
  delete (globalThis as Record<symbol, unknown>)[KEY];
  if (savedDb === undefined) delete process.env.OPENQUIRE_DB;
  else process.env.OPENQUIRE_DB = savedDb;
  rmSync(dir, { recursive: true, force: true });
});

test('the runtime is a singleton and marks a crashed generation as interrupted, keeping its partial text', async () => {
  const path = join(dir, 'nested', 'openquire.db');
  // Seed the file the way a crashed server would have left it.
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(dir, 'nested'));
  const seed = openDb(path);
  const storyId = stories.create(seed, 1, { title: 'T', newCharacters: ['C'] });
  const thread = threads.active(seed, storyId);
  const msgId = threads.addMessage(seed, thread.id, 'assistant', 'partial te');
  seed.run("INSERT INTO generations (kind, thread_id, target_id, status, request_json) VALUES ('brainstorm', ?, ?, 'streaming', '{}')", [thread.id, msgId]);
  seed.close();

  delete (globalThis as Record<symbol, unknown>)[KEY];
  process.env.OPENQUIRE_DB = path;
  const a = runtime();
  expect(runtime()).toBe(a);

  const gen = await a.data.generations.get(1);
  expect(gen?.status).toBe('error');
  expect(gen?.error).toBe('Interrupted (server restarted)');
  const state = await a.data.workbench.state(1, storyId);
  expect(state?.answer?.content).toBe('partial te');
  expect(state?.answer?.generation?.live).toBe(false);
});
