/** A stand-in for the browser's EventSource: the test plays the server, firing events and transport errors. */
export class FakeEventSource {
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

/** Puts FakeEventSource in place of the global EventSource, with no sources yet. */
export function installFakeEventSource(): void {
  FakeEventSource.all = [];
  (globalThis as Record<string, unknown>).EventSource = FakeEventSource;
}

/** Takes the fake away again. */
export function removeFakeEventSource(): void {
  delete (globalThis as Record<string, unknown>).EventSource;
}
