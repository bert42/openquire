import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import type { EndStatus } from '#lib/client/follower.svelte';
import { FakeEventSource, installFakeEventSource, removeFakeEventSource } from '../helpers/fake-event-source';
import { mountFollower, type MountedFollower } from '../helpers/follower-harness.svelte';

const LOST = 'Lost the connection to OpenQuire. Reload the page to see the latest text.';

const sources = () => FakeEventSource.all;
const last = () => FakeEventSource.all.at(-1)!;
/** Lets the promises that are due settle (the re-read and what follows it). */
const settle = () => new Promise<void>((r) => setTimeout(r, 0));

const realFetch = globalThis.fetch;
let mounted: MountedFollower | null = null;

/**
 * Mounts a follower whose refresh and onEnd are written down in `log`.
 * @param refresh what the re-read does besides being logged
 */
function mount(refresh: () => Promise<void> = async () => {}) {
  const log: string[] = [];
  mounted = mountFollower({
    refresh: async () => {
      log.push('refresh');
      await refresh();
    },
    onEnd: (status: EndStatus) => log.push(`end:${status}`),
  });
  return { ...mounted, f: mounted.follower, log };
}

beforeEach(installFakeEventSource);
afterEach(() => {
  mounted?.destroy();
  mounted = null;
  jest.useRealTimers();
  removeFakeEventSource();
  globalThis.fetch = realFetch;
});

test('a run the page data says is live is attached once, however often the data is re-read', () => {
  const { f, setStored } = mount();
  expect(sources()).toHaveLength(0);
  expect(f.live).toBe(false);
  setStored({ id: 5, live: true });
  expect(sources()).toHaveLength(1);
  expect(last().url).toBe('/generations/5/stream');
  expect(f.live).toBe(true);
  setStored({ id: 5, live: true });
  expect(sources()).toHaveLength(1);
  last().emit('delta', { content: 'Hel', reasoning: 'hm' });
  last().emit('delta', { content: 'lo' });
  expect(f.content).toBe('Hello');
  expect(f.reasoning).toBe('hm');
});

test('follow before the re-read data says the run is live does not attach twice, nor forget it meanwhile', () => {
  const { f, setStored } = mount();
  // the page shows an earlier run that has ended
  setStored({ id: 4, live: false });
  f.follow(7);
  expect(sources()).toHaveLength(1);
  expect(last().url).toBe('/generations/7/stream');
  f.follow(7);
  // the data is re-read before it knows the new run: the stream goes on, nothing is forgotten
  setStored({ id: 4, live: false });
  setStored({ id: 7, live: true });
  expect(sources()).toHaveLength(1);
  expect(f.live).toBe(true);
});

test('at the end the page data is re-read first, then onEnd hears the status; live until the re-read is done', async () => {
  let reread!: () => void;
  const { f, setStored, log, flush } = mount(() => new Promise<void>((r) => (reread = r)));
  setStored({ id: 5, live: true });
  last().emit('end', { status: 'aborted' });
  flush();
  expect(log).toEqual(['refresh']);
  expect(f.live).toBe(true);
  setStored({ id: 5, live: false });
  reread();
  await settle();
  flush();
  expect(log).toEqual(['refresh', 'end:aborted']);
  expect(f.live).toBe(false);
  expect(f.error).toBeNull();
});

test('a failed run ends with its status, and its provider message is not the lost-connection error', async () => {
  let reread!: () => void;
  const { f, setStored, log, flush } = mount(() => new Promise<void>((r) => (reread = r)));
  setStored({ id: 5, live: true });
  last().emit('end', { status: 'error', error: 'mock exploded' });
  flush();
  // being re-read: still busy, and the page data still says live, but this is no lost connection
  expect(f.live).toBe(true);
  expect(f.error).toBeNull();
  setStored({ id: 5, live: false });
  reread();
  await settle();
  expect(log).toEqual(['refresh', 'end:error']);
  expect(f.live).toBe(false);
  expect(f.error).toBeNull();
});

test('a stream that gives up while the run is still live on the server stops looking busy and says so', async () => {
  jest.useFakeTimers();
  const { f, setStored, log, flush } = mount();
  setStored({ id: 5, live: true });
  last().fail();
  jest.advanceTimersByTime(1000);
  last().fail();
  jest.useRealTimers();
  await settle();
  flush();
  // the re-read still says live: no second attach, not busy, the reason shown
  expect(log).toEqual(['refresh', 'end:error']);
  expect(sources()).toHaveLength(2);
  expect(f.live).toBe(false);
  expect(f.error).toBe(LOST);
  // a later re-read that finds the run over takes the error away
  setStored({ id: 5, live: false });
  expect(f.error).toBeNull();
});

test('once nothing runs the run is forgotten, so a new run with the same id is followed again', async () => {
  const { f, setStored, log } = mount(async () => setStored({ id: 5, live: false }));
  setStored({ id: 5, live: true });
  last().emit('end', { status: 'done' });
  await settle();
  expect(log).toEqual(['refresh', 'end:done']);
  // the database gives the next run the same id
  setStored({ id: 5, live: true });
  expect(sources()).toHaveLength(2);
  expect(f.live).toBe(true);
  // and an action that starts one with a reused id is followed too
  last().emit('end', { status: 'done' });
  await settle();
  f.follow(5);
  expect(sources()).toHaveLength(3);
});

test('stop posts the abort of the followed run; a non-2xx answer or a network error is a fail', async () => {
  const calls: { url: string; method?: string }[] = [];
  let answer: () => Promise<Response> = async () => new Response(null, { status: 204 });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method });
    return answer();
  }) as unknown as typeof fetch;
  const { f, setStored } = mount();
  // nothing to stop
  expect(await f.stop()).toBeUndefined();
  expect(calls).toEqual([]);
  // the stored live run, before it is followed by an action
  setStored({ id: 9, live: true });
  expect(await f.stop()).toBeUndefined();
  expect(calls).toEqual([{ url: '/api/generations/9/abort', method: 'POST' }]);
  answer = async () => new Response('nope', { status: 409 });
  expect(await f.stop()).toBe('fail');
  answer = async () => {
    throw new TypeError('Failed to fetch');
  };
  expect(await f.stop()).toBe('fail');
});

test('stop aborts the run an action started, even before the page data knows it', async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(url);
    return new Response(null, { status: 200 });
  }) as unknown as typeof fetch;
  const { f, setStored } = mount();
  setStored({ id: 4, live: false });
  f.follow(12);
  expect(await f.stop()).toBeUndefined();
  expect(urls).toEqual(['/api/generations/12/abort']);
});

test('the component going away detaches the stream without reporting an end', () => {
  const { setStored, destroy, log } = mount();
  setStored({ id: 5, live: true });
  destroy();
  mounted = null;
  expect(last().closed).toBe(true);
  last().emit('end', { status: 'done' });
  expect(log).toEqual([]);
});
