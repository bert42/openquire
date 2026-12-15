import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { createAutosave, keepUnsent, refusedText, SAVE_FAILED_TEXT, takeUnsent, UNSENT_MS, type Autosave } from '#lib/client/autosave';

/** One request the field made: what it sent, and handles to answer it. */
type Call = { url: string; body: URLSearchParams; keepalive: boolean; answer(status: number, text?: string): Promise<void>; drop(): Promise<void> };

/** Lets pending promise callbacks run (fake timers do not run microtasks). */
async function tick(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** A fetch whose requests wait until the test answers them. */
function fakeFetch(): { calls: Call[]; fetch: typeof fetch } {
  const calls: Call[] = [];
  const fn = (url: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      calls.push({
        url: String(url),
        body: init?.body as URLSearchParams,
        keepalive: init?.keepalive === true,
        answer: async (status, text = '') => {
          resolve(new Response(status === 204 ? null : text, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } }));
          await tick();
        },
        drop: async () => {
          reject(new TypeError('Failed to fetch'));
          await tick();
        },
      });
    });
  return { calls, fetch: fn as unknown as typeof fetch };
}

let net: ReturnType<typeof fakeFetch>;
let beacons: { url: string; body: URLSearchParams }[];

/** A notes field over the fake network, starting from the saved text `initial`. */
function field(initial = ''): Autosave {
  return createAutosave({
    url: '/api/stories/1/autosave',
    field: 'notes',
    initial,
    fetch: net.fetch,
    beacon: (url, body) => (beacons.push({ url, body }), true),
  });
}

/** Advances the fake clock, then lets the requests it started get going. */
async function advance(ms: number): Promise<void> {
  jest.advanceTimersByTime(ms);
  await tick();
}

beforeEach(() => {
  net = fakeFetch();
  beacons = [];
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

test('field goes pending → saved → clears', async () => {
  const f = field();
  f.input('Mara');
  expect(f.state).toBe('pending');
  await advance(799);
  expect(net.calls.length).toBe(0);
  await advance(1);
  expect(net.calls.length).toBe(1);
  expect(net.calls[0]!.url).toBe('/api/stories/1/autosave');
  expect(Object.fromEntries(net.calls[0]!.body)).toEqual({ field: 'notes', value: 'Mara' });
  expect(f.state).toBe('pending');
  await net.calls[0]!.answer(204);
  expect(f.state).toBe('saved');
  await advance(1499);
  expect(f.state).toBe('saved');
  await advance(2);
  expect(f.state).toBe('idle');
});

test('keystrokes inside the pause restart it: one request carries the last text', async () => {
  const f = field();
  f.input('M');
  await advance(500);
  f.input('Ma');
  await advance(500);
  f.input('Mar');
  await advance(799);
  expect(net.calls.length).toBe(0);
  await advance(1);
  expect(net.calls.map((c) => c.body.get('value'))).toEqual(['Mar']);
  expect(f.state).toBe('pending');
});

test('saved state does not clear a newer pending state', async () => {
  const f = field();
  f.input('a');
  await advance(800);
  await net.calls[0]!.answer(204);
  expect(f.state).toBe('saved');
  await advance(500);
  f.input('ab');
  await advance(1500);
  expect(f.state).toBe('pending');
});

test('failed save keeps red until next success, error text shown', async () => {
  const f = field();
  f.input('x');
  await advance(800);
  await net.calls[0]!.answer(400, 'Server said no');
  expect(f.state).toBe('failed');
  expect(f.error).toBe('Server said no');
  await advance(5000);
  expect(f.state).toBe('failed');
  f.input('xy');
  expect(f.state).toBe('pending');
  expect(f.error).toBe('Server said no');
  await advance(800);
  await net.calls[1]!.answer(204);
  expect(f.state).toBe('saved');
  expect(f.error).toBeNull();
});

test('a refusal without a reason names the status; a save that could not be sent says so; both in plain words', async () => {
  const f = field();
  f.input('x');
  await advance(800);
  await net.calls[0]!.answer(413, '');
  expect(f.state).toBe('failed');
  expect(f.error).toBe(refusedText(413));
  expect(refusedText(413)).toBe('OpenQuire refused to save this text (error 413); your text is still here.');
  expect(SAVE_FAILED_TEXT).toContain('Could not save');

  const g = field();
  g.input('y');
  await advance(800);
  await net.calls[1]!.drop();
  expect(g.state).toBe('failed');
  expect(g.error).toBe(SAVE_FAILED_TEXT);
});

test('a save that returns after more typing stays pending, not saved', async () => {
  const f = field();
  f.input('first');
  await advance(800);
  f.input('first and more');
  await net.calls[0]!.answer(204);
  expect(f.state).toBe('pending');
  await advance(2000);
  expect(f.state).toBe('pending');
  // The follow-up save carries the current text: now it is saved.
  expect(net.calls.map((c) => c.body.get('value'))).toEqual(['first', 'first and more']);
  await net.calls[1]!.answer(204);
  expect(f.state).toBe('saved');
});

test('an older failed response does not turn a newer pending state red', async () => {
  const f = field();
  f.input('one');
  await advance(800);
  f.input('one two');
  await net.calls[0]!.answer(409, 'Busy');
  expect(f.state).toBe('pending');
  expect(f.error).toBe('Busy');
  await advance(800);
  await net.calls[1]!.answer(204);
  expect(f.state).toBe('saved');
  expect(f.error).toBeNull();
});

test('only one request at a time: text typed while one is in flight goes out after it', async () => {
  const f = field();
  f.input('a');
  await advance(800);
  f.input('ab');
  await advance(800); // the pause ends while the first request is still out
  expect(net.calls.length).toBe(1);
  await net.calls[0]!.answer(204);
  expect(net.calls.map((c) => c.body.get('value'))).toEqual(['a', 'ab']);
  await net.calls[1]!.answer(204);
  expect(f.state).toBe('saved');
});

test('flush (blur) saves at once and reports whether the server holds the text', async () => {
  const f = field();
  f.input('now');
  const done = f.flush();
  await tick();
  expect(net.calls.length).toBe(1);
  await net.calls[0]!.answer(204);
  expect(await done).toBe(true);
  expect(f.state).toBe('saved');
  await advance(800);
  expect(net.calls.length).toBe(1); // the pause timer was cancelled

  f.input('now refused');
  const refused = f.flush();
  await tick();
  await net.calls[1]!.answer(409, 'This chapter was already accepted; reload the page');
  expect(await refused).toBe(false);
  expect(f.state).toBe('failed');
});

test('flush with nothing typed sends nothing', async () => {
  const f = field('kept');
  expect(await f.flush()).toBe(true);
  expect(net.calls.length).toBe(0);
  expect(f.state).toBe('idle');
});

test('flush waits for the request in flight, then sends the newer text', async () => {
  const f = field();
  f.input('a');
  await advance(800);
  f.input('abc');
  const done = f.flush();
  await tick();
  expect(net.calls.length).toBe(1);
  await net.calls[0]!.answer(204);
  expect(net.calls.length).toBe(2);
  await net.calls[1]!.answer(204);
  expect(await done).toBe(true);
});

test('typing back to the saved text cancels the pending save at once', async () => {
  const f = field('Mara');
  f.input('Marab');
  expect(f.state).toBe('pending');
  f.input('Mara');
  expect(f.state).toBe('idle');
  await advance(2000);
  expect(net.calls.length).toBe(0);
});

test('typing back to the saved text while a save is out still saves the text the box holds', async () => {
  const f = field('a');
  f.input('ab');
  await advance(800);
  f.input('a');
  expect(f.state).toBe('pending');
  await net.calls[0]!.answer(204);
  await advance(800);
  expect(net.calls.map((c) => c.body.get('value'))).toEqual(['ab', 'a']);
  await net.calls[1]!.answer(204);
  expect(f.state).toBe('saved');
});

test('typing back to the saved text while a save is out that then fails settles once the pause ends', async () => {
  const f = field('a');
  f.input('ab');
  await advance(800);
  f.input('a');
  await net.calls[0]!.answer(409, 'Busy');
  expect(f.state).toBe('pending');
  await advance(800);
  expect(net.calls.length).toBe(1); // the server still holds "a": nothing to send
  expect(f.state).toBe('idle');
  expect(f.error).toBeNull();
  expect(await f.flush()).toBe(true);
});

test('flushOnUnload sends a beacon only when a save is pending', async () => {
  const f = field('a');
  f.flushOnUnload();
  expect(beacons.length).toBe(0);
  f.input('ab');
  f.flushOnUnload();
  expect(beacons.length).toBe(1);
  expect(beacons[0]!.url).toBe('/api/stories/1/autosave');
  expect(Object.fromEntries(beacons[0]!.body)).toEqual({ field: 'notes', value: 'ab' });
  await advance(2000);
  expect(net.calls.length).toBe(0); // the beacon carried it; the pause timer was cancelled
});

test('flushOnUnload also covers a save still in flight', async () => {
  const f = field();
  f.input('x');
  await advance(800);
  f.flushOnUnload();
  expect(beacons.map((b) => b.body.get('value'))).toEqual(['x']);
});

test('saves do not use keepalive: browsers refuse a keepalive body over 64 KiB, and long fields are longer', async () => {
  const f = field();
  // ~100 KB of accented prose, well over 64 KiB once URL-encoded
  const long = 'Él érezte, hogy a világítótorony lámpája még ég. '.repeat(2000);
  f.input(long);
  await advance(800);
  expect(net.calls[0]!.keepalive).toBe(false);
  expect(net.calls[0]!.body.get('value')).toBe(long);
  expect(net.calls[0]!.body.toString().length).toBeGreaterThan(64 * 1024);
  await net.calls[0]!.answer(204);
  expect(f.state).toBe('saved');
});

test('a beacon the browser refuses (too large) falls back to a plain request with the whole text', async () => {
  const long = 'é'.repeat(70_000);
  const f = createAutosave({ url: '/u', field: 'text', initial: '', fetch: net.fetch, beacon: () => false });
  f.input(long);
  f.flushOnUnload();
  await tick();
  expect(net.calls.length).toBe(1);
  expect(net.calls[0]!.keepalive).toBe(false);
  expect(net.calls[0]!.body.get('value')).toBe(long);
  expect(f.state).toBe('pending');
});

test('flush after a failed save sends it again, and can succeed', async () => {
  const f = field();
  f.input('edited while busy');
  await advance(800);
  await net.calls[0]!.answer(409, 'Busy');
  expect(f.state).toBe('failed');
  // the pause alone never resends a failed text
  await advance(5000);
  expect(net.calls.length).toBe(1);
  // an explicit flush (blur, Done, leaving the page) does
  const done = f.flush();
  await tick();
  expect(net.calls.map((c) => c.body.get('value'))).toEqual(['edited while busy', 'edited while busy']);
  await net.calls[1]!.answer(204);
  expect(await done).toBe(true);
  expect(f.state).toBe('saved');
  expect(f.error).toBeNull();
});

test('a flush queued behind a save that then fails still retries it', async () => {
  const f = field();
  f.input('x');
  await advance(800);
  const done = f.flush();
  await net.calls[0]!.answer(409, 'Busy');
  expect(net.calls.length).toBe(2);
  await net.calls[1]!.answer(204);
  expect(await done).toBe(true);
});

test('leaving the page after a failed save retries it when the beacon is refused', async () => {
  const f = createAutosave({ url: '/u', field: 'text', initial: '', fetch: net.fetch, beacon: () => false });
  f.input('x');
  await advance(800);
  await net.calls[0]!.answer(409, 'Busy');
  f.flushOnUnload();
  await tick();
  expect(net.calls.length).toBe(2);
});

test('markSaved shows the saved flash, then clears; typing the same text again saves nothing', async () => {
  const f = field('old');
  f.markSaved('new from the server');
  expect(f.state).toBe('saved');
  await advance(1501);
  expect(f.state).toBe('idle');
  f.input('new from the server');
  expect(f.state).toBe('idle');
  await advance(1000);
  expect(net.calls.length).toBe(0);
});

test('discard drops the typing not yet saved: nothing is sent, now or on flush', async () => {
  const f = field('kept');
  f.input('typed, then reverted');
  await f.discard();
  expect(f.state).toBe('idle');
  await advance(2000);
  expect(net.calls.length).toBe(0);
  expect(await f.flush()).toBe(true);
  expect(net.calls.length).toBe(0);
});

test('discard lets a save already out land, but sends nothing typed after it', async () => {
  const f = field();
  f.input('a');
  await advance(800);
  f.input('ab');
  const done = f.discard();
  await tick();
  await net.calls[0]!.answer(204);
  await done;
  expect(f.state).toBe('idle');
  await advance(2000);
  expect(await f.flush()).toBe(true);
  expect(net.calls.map((c) => c.body.get('value'))).toEqual(['a']);
  f.input('abc');
  await advance(800);
  expect(net.calls.map((c) => c.body.get('value'))).toEqual(['a', 'abc']);
});

test('restore after discard (the action was refused) makes the dropped text pending again, and saves it', async () => {
  const f = field('kept');
  f.input('typed, revert refused');
  const restore = await f.discard();
  restore();
  expect(f.state).toBe('pending');
  const done = f.flush();
  await tick();
  expect(net.calls.map((c) => c.body.get('value'))).toEqual(['typed, revert refused']);
  await net.calls[0]!.answer(204);
  expect(await done).toBe(true);
});

test('restore does nothing once newer text was typed, or when nothing was dropped', async () => {
  const f = field('kept');
  f.input('dropped');
  const restore = await f.discard();
  f.input('newer');
  restore();
  await advance(800);
  expect(net.calls.map((c) => c.body.get('value'))).toEqual(['newer']);
  await net.calls[0]!.answer(204);
  const none = await f.discard();
  none();
  expect(f.state).not.toBe('pending');
  await advance(2000);
  expect(net.calls.length).toBe(1);
});

test('subscribers hear every change until they unsubscribe', async () => {
  const f = field();
  const seen: string[] = [];
  const off = f.subscribe(() => seen.push(f.state));
  f.input('a');
  await advance(800);
  await net.calls[0]!.answer(204);
  off();
  await advance(1500);
  expect(seen).toEqual(['pending', 'saved']);
});

/** A minimal in-memory Storage. */
function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

test('text handed to a beacon is kept for the next page once, and only for a short while', () => {
  const s = memoryStorage();
  keepUnsent('/api/stories/1/autosave#notes', 'typed before reload', 1000, s);
  expect(takeUnsent('/api/stories/1/autosave#guide', 1000, s)).toBeNull();
  expect(takeUnsent('/api/stories/1/autosave#notes', 1500, s)).toBe('typed before reload');
  expect(takeUnsent('/api/stories/1/autosave#notes', 1500, s)).toBeNull();

  keepUnsent('k', 'old', 1000, s);
  expect(takeUnsent('k', 1000 + UNSENT_MS + 1, s)).toBeNull();
  expect(s.length).toBe(0);
});

test('the handoff carries a field far over 64 KiB, and a full store (quota) throws nothing', () => {
  const s = memoryStorage();
  const long = 'Ő'.repeat(100_000);
  keepUnsent('k', long, 1000, s);
  expect(takeUnsent('k', 1000, s)).toBe(long);
  const full = { ...memoryStorage(), setItem: () => { throw new DOMException('quota', 'QuotaExceededError'); } } as Storage;
  expect(() => keepUnsent('k', long, 0, full)).not.toThrow();
});

test('a corrupt or unavailable store keeps nothing and throws nothing', () => {
  const s = memoryStorage();
  s.setItem('openquire:unsent:k', '{nope');
  expect(takeUnsent('k', 0, s)).toBeNull();
  const broken = { ...memoryStorage(), setItem: () => { throw new Error('denied'); }, getItem: () => { throw new Error('denied'); } } as Storage;
  expect(() => keepUnsent('k', 'v', 0, broken)).not.toThrow();
  expect(takeUnsent('k', 0, broken)).toBeNull();
  expect(takeUnsent('k', 0, undefined)).toBeNull();
});


test('compose turns the box text into the text that is posted, by request and by beacon', async () => {
  const f = createAutosave({
    url: '/api/drafts/1/autosave',
    field: 'text',
    initial: 'two',
    fetch: net.fetch,
    beacon: (url, body) => (beacons.push({ url, body }), true),
    compose: (v) => `one\n\n${v}\n\nthree`,
  });
  f.input('TWO');
  await advance(800);
  expect(Object.fromEntries(net.calls[0]!.body)).toEqual({ field: 'text', value: 'one\n\nTWO\n\nthree' });
  await net.calls[0]!.answer(204);
  expect(f.state).toBe('saved');
  // typed back to what the server holds: nothing to send
  f.input('TWO');
  await advance(800);
  expect(net.calls.length).toBe(1);
  f.input('2');
  f.flushOnUnload();
  expect(beacons.map((b) => b.body.get('value'))).toEqual(['one\n\n2\n\nthree']);
});


test('extra fields are read at each send; onSaved sees the answer before the next save goes out', async () => {
  let base = 3;
  const seen: number[] = [];
  const f = createAutosave({
    url: '/api/drafts/1/autosave',
    field: 'text',
    initial: 'a',
    fetch: net.fetch,
    beacon: (url, body) => (beacons.push({ url, body }), true),
    extra: () => ({ base: String(base) }),
    onSaved: async (res) => {
      const step = ((await res.json()) as { step: number }).step;
      seen.push(step);
      base = step;
    },
  });
  f.input('ab');
  await advance(800);
  f.input('abc'); // typed while the first save is out: it goes once the answer is in, with the answered base
  expect(Object.fromEntries(net.calls[0]!.body)).toEqual({ field: 'text', value: 'ab', base: '3' });
  await net.calls[0]!.answer(200, '{"step":4}');
  await advance(800);
  expect(Object.fromEntries(net.calls[1]!.body)).toEqual({ field: 'text', value: 'abc', base: '4' });
  await net.calls[1]!.answer(200, '{"step":4}');
  expect([f.state, seen]).toEqual(['saved', [4, 4]]);
  f.input('abcd');
  f.flushOnUnload();
  expect(Object.fromEntries(beacons[0]!.body)).toEqual({ field: 'text', value: 'abcd', base: '4' });
});
