import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { createGenerationStream } from '#lib/client/stream.svelte';

/** A stand-in for the browser's EventSource: the test plays the server, firing events and transport errors. */
class FakeEventSource {
  static all: FakeEventSource[] = [];
  readonly url: string;
  closed = false;
  onerror: ((e: Event) => void) | null = null;
  private listeners = new Map<string, ((e: MessageEvent) => void)[]>();
  constructor(url: string) {
    this.url = url;
    FakeEventSource.all.push(this);
  }
  addEventListener(type: string, fn: (e: MessageEvent) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close(): void {
    this.closed = true;
  }
  /** The server sends an event with JSON data. */
  emit(type: string, data: unknown): void {
    if (this.closed) return;
    for (const fn of this.listeners.get(type) ?? []) fn(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
  /** The connection fails. */
  fail(): void {
    if (!this.closed) this.onerror?.(new Event('error'));
  }
}

const sources = () => FakeEventSource.all;
const last = () => FakeEventSource.all.at(-1)!;

beforeEach(() => {
  FakeEventSource.all = [];
  (globalThis as Record<string, unknown>).EventSource = FakeEventSource;
});
afterEach(() => {
  jest.useRealTimers();
  delete (globalThis as Record<string, unknown>).EventSource;
});

test('attach opens the generation stream and collects content and reasoning while live', () => {
  const s = createGenerationStream();
  expect(s.live).toBe(false);
  s.attach(5, () => {});
  expect(last().url).toBe('/generations/5/stream');
  expect(s.live).toBe(true);
  last().emit('delta', { content: 'Hel' });
  last().emit('delta', { reasoning: 'th' });
  last().emit('delta', { content: 'lo' });
  expect(s.content).toBe('Hello');
  expect(s.reasoning).toBe('th');
  expect(s.error).toBeNull();
});

test('end closes the source, ends live and reports the status once', () => {
  const s = createGenerationStream();
  const ends: string[] = [];
  s.attach(5, (st) => ends.push(st));
  last().emit('delta', { content: 'Part' });
  last().emit('end', { status: 'error', error: 'mock 502: Provider returned error' });
  expect(last().closed).toBe(true);
  expect(s.live).toBe(false);
  expect(s.error).toBe('mock 502: Provider returned error');
  expect(s.content).toBe('Part');
  expect(ends).toEqual(['error']);
  // no reconnect after the end
  last().fail();
  expect(sources()).toHaveLength(1);
});

test('attach resets the buffers first, so a replay never doubles the text', () => {
  const s = createGenerationStream();
  s.attach(5, () => {});
  last().emit('delta', { content: 'Hello' });
  last().emit('delta', { reasoning: 'hm' });
  // the page comes back to the same generation: the server replays everything so far
  s.attach(5, () => {});
  expect(sources()[0]!.closed).toBe(true);
  expect(s.content).toBe('');
  expect(s.reasoning).toBe('');
  last().emit('delta', { content: 'Hello' });
  last().emit('delta', { content: ' world' });
  expect(s.content).toBe('Hello world');
  expect(s.reasoning).toBe('');
});

test('a transport error while live re-attaches once after 1 s; the replay is not doubled', () => {
  jest.useFakeTimers();
  const s = createGenerationStream();
  const ends: string[] = [];
  s.attach(5, (st) => ends.push(st));
  last().emit('delta', { content: 'Hel' });
  last().fail();
  expect(sources()[0]!.closed).toBe(true); // no browser auto-reconnect loop
  expect(s.live).toBe(true);
  jest.advanceTimersByTime(999);
  expect(sources()).toHaveLength(1);
  jest.advanceTimersByTime(1);
  expect(sources()).toHaveLength(2);
  expect(last().url).toBe('/generations/5/stream');
  last().emit('delta', { content: 'Hel' }); // replay
  last().emit('delta', { content: 'lo' });
  expect(s.content).toBe('Hello');
  last().emit('end', { status: 'done' });
  expect(ends).toEqual(['done']);
  expect(s.live).toBe(false);
});

test('a second transport error gives up: not live, the reason shown, the end reported as an error', () => {
  jest.useFakeTimers();
  const s = createGenerationStream();
  const ends: string[] = [];
  s.attach(5, (st) => ends.push(st));
  last().fail();
  jest.advanceTimersByTime(1000);
  last().fail();
  jest.advanceTimersByTime(5000);
  expect(sources()).toHaveLength(2);
  expect(sources().every((x) => x.closed)).toBe(true);
  expect(s.live).toBe(false);
  expect(s.error).not.toBeNull();
  expect(ends).toEqual(['error']);
});

test('detach closes the source, cancels a pending re-attach and reports nothing', () => {
  jest.useFakeTimers();
  const s = createGenerationStream();
  const ends: string[] = [];
  s.attach(5, (st) => ends.push(st));
  last().fail();
  s.detach();
  jest.advanceTimersByTime(5000);
  expect(sources()).toHaveLength(1);
  expect(s.live).toBe(false);
  expect(ends).toEqual([]);
  s.attach(6, (st) => ends.push(st));
  s.detach();
  expect(last().closed).toBe(true);
  last().emit('end', { status: 'done' });
  expect(ends).toEqual([]);
});

test('a re-attach that delivers an event counts as recovered: a later drop re-attaches again instead of giving up', () => {
  jest.useFakeTimers();
  const s = createGenerationStream();
  const ends: string[] = [];
  s.attach(5, (st) => ends.push(st));
  last().emit('delta', { content: 'Hel' });
  last().fail();
  jest.advanceTimersByTime(1000);
  last().emit('delta', { content: 'Hel' }); // the replay: this connection works
  last().fail(); // a second transient drop, much later
  expect(s.live).toBe(true);
  expect(s.error).toBeNull();
  jest.advanceTimersByTime(1000);
  expect(sources()).toHaveLength(3);
  last().emit('delta', { content: 'Hello' });
  expect(s.content).toBe('Hello');
  last().emit('end', { status: 'done' });
  expect(ends).toEqual(['done']);
});
