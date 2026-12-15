import { afterEach, expect, jest, test } from 'bun:test';
import { generationEvents } from '../src/lib/server/sse-out';
import type { GenerationRow, Listener } from '../src/lib/server/workbench/generations';
import { parseSse, readAll } from './helpers/sse';

afterEach(() => {
  jest.useRealTimers();
});

/** A generation row in the given state. */
const row = (status: GenerationRow['status'], error: string | null = null): GenerationRow => ({
  id: 7,
  kind: 'brainstorm',
  thread_id: 1,
  story_id: null,
  owner_id: null,
  target_id: 2,
  status,
  request_json: '{}',
  error,
});

/**
 * A fake in-process run: subscribe replays what was streamed so far (content, then reasoning), then delivers live
 * deltas and the end, like the engine does.
 */
function fakeRun(sofar: { content?: string; reasoning?: string } = {}) {
  const listeners = new Set<Listener>();
  let running = true;
  let unsubscribed = 0;
  return {
    deps: {
      isRunning: (id: number) => running && id === 7,
      subscribe: (_id: number, l: Listener) => {
        if (sofar.content) l.onDelta({ content: sofar.content });
        if (sofar.reasoning) l.onDelta({ reasoning: sofar.reasoning });
        listeners.add(l);
        return () => {
          unsubscribed++;
          listeners.delete(l);
        };
      },
    },
    delta(d: { content?: string; reasoning?: string }) {
      for (const l of listeners) l.onDelta(d);
    },
    end(status: 'done' | 'error' | 'aborted', error?: string) {
      running = false;
      for (const l of [...listeners]) l.onEnd(status, error);
      listeners.clear();
    },
    get listeners() {
      return listeners.size;
    },
    get unsubscribed() {
      return unsubscribed;
    },
  };
}

test('a running generation streams the replay, then live deltas, then one end, and closes', async () => {
  const run = fakeRun({ content: 'Hel', reasoning: 'th' });
  const body = readAll(generationEvents(row('streaming'), run.deps));
  run.delta({ reasoning: 'ink' });
  run.delta({ content: 'lo <b>' });
  run.end('done');
  expect(parseSse(await body)).toEqual([
    { event: 'delta', data: { content: 'Hel' } },
    { event: 'delta', data: { reasoning: 'th' } },
    { event: 'delta', data: { reasoning: 'ink' } },
    { event: 'delta', data: { content: 'lo <b>' } },
    { event: 'end', data: { status: 'done' } },
  ]);
  expect(run.listeners).toBe(0);
});

test('the wire format is event and JSON data lines', async () => {
  const run = fakeRun();
  const body = readAll(generationEvents(row('streaming'), run.deps));
  run.delta({ content: 'a' });
  run.end('error', 'mock 502: Provider returned error');
  expect(await body).toBe('event: delta\ndata: {"content":"a"}\n\nevent: end\ndata: {"status":"error","error":"mock 502: Provider returned error"}\n\n');
});

test('a finished row answers exactly one end built from the row', async () => {
  const notRunning = { isRunning: () => false, subscribe: () => () => {} };
  expect(parseSse(await readAll(generationEvents(row('done'), notRunning)))).toEqual([{ event: 'end', data: { status: 'done' } }]);
  expect(parseSse(await readAll(generationEvents(row('aborted'), notRunning)))).toEqual([{ event: 'end', data: { status: 'aborted' } }]);
  expect(parseSse(await readAll(generationEvents(row('error', 'mock: boom'), notRunning)))).toEqual([
    { event: 'end', data: { status: 'error', error: 'mock: boom' } },
  ]);
});

test('a pending or streaming row that is not running reports the interrupted error (server restarted)', async () => {
  const notRunning = { isRunning: () => false, subscribe: () => () => {} };
  for (const status of ['pending', 'streaming'] as const) {
    expect(parseSse(await readAll(generationEvents(row(status), notRunning)))).toEqual([
      { event: 'end', data: { status: 'error', error: 'Interrupted (server restarted)' } },
    ]);
  }
});

test('a keep-alive comment goes out every interval while the generation runs', async () => {
  jest.useFakeTimers();
  const run = fakeRun();
  const reader = generationEvents(row('streaming'), run.deps).getReader();
  jest.advanceTimersByTime(15_000);
  const first = await reader.read();
  expect(new TextDecoder().decode(first.value)).toBe(': keep-alive\n\n');
  run.end('done');
  const rest: string[] = [];
  for (let r = await reader.read(); !r.done; r = await reader.read()) rest.push(new TextDecoder().decode(r.value));
  expect(rest).toEqual(['event: end\ndata: {"status":"done"}\n\n']);
  // ended: the keep-alive timer is gone, so nothing more is written
  jest.advanceTimersByTime(60_000);
  expect(await reader.read()).toEqual({ done: true, value: undefined });
});

test('the keep-alive interval can be set', async () => {
  jest.useFakeTimers();
  const run = fakeRun();
  const reader = generationEvents(row('streaming'), { ...run.deps, keepAliveMs: 1000 }).getReader();
  jest.advanceTimersByTime(1000);
  expect(new TextDecoder().decode((await reader.read()).value)).toBe(': keep-alive\n\n');
  await reader.cancel();
});

test('cancelling the stream unsubscribes; the run goes on without it', async () => {
  const run = fakeRun({ content: 'one ' });
  const reader = generationEvents(row('streaming'), run.deps).getReader();
  await reader.read();
  await reader.cancel();
  expect(run.unsubscribed).toBe(1);
  expect(run.listeners).toBe(0);
  // later deltas and the end reach no listener of the cancelled stream (and do not throw)
  run.delta({ content: 'two' });
  run.end('done');
  expect(run.unsubscribed).toBe(1);
});
