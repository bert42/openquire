/** Where an autosave field stands: nothing to save, a save pending, just saved, or the last save failed. */
export type AutosaveState = 'idle' | 'pending' | 'saved' | 'failed';

/** One autosaving field's save logic, independent of the DOM. */
export type Autosave = {
  readonly state: AutosaveState;
  /** Why the last save failed; kept until the next successful save. */
  readonly error: string | null;
  /** The field's text changed (a keystroke). */
  input(value: string): void;
  /** Saves now (blur, or before an action that needs the text stored); true once the server holds the current text. */
  flush(): Promise<boolean>;
  /** The page is going away: hands a pending save to the browser (sendBeacon). */
  flushOnUnload(): void;
  /** The server already holds this text (it was just stored by another request): shows the saved flash. */
  markSaved(value: string): void;
  /**
   * Drops the typing not yet saved (an action is about to replace the text on the server): waits for a save already
   * out, then nothing more is sent until the next keystroke. Resolves a restore function: call it when the action was
   * refused, and the dropped text is pending again (saved after the pause, or by the next flush).
   */
  discard(): Promise<() => void>;
  /** Calls fn on every change of state or error; returns the unsubscribe function. */
  subscribe(fn: () => void): () => void;
};

/** Shown under a field when a save could not be sent at all (no answer from the server). */
export const SAVE_FAILED_TEXT = 'Could not save. Check that OpenQuire is still running; your text is still here.';

/**
 * Shown when the server refused a save without saying why (no plain-text reason), with its status.
 * @param status the HTTP status of the refusal
 */
export function refusedText(status: number): string {
  return `OpenQuire refused to save this text (error ${status}); your text is still here.`;
}

/**
 * The reason a refused save shows: the server's plain-text answer, else refusedText(status).
 * @param res the failed response
 */
async function reasonOf(res: Response): Promise<string> {
  const text = (await res.text().catch(() => '')).trim();
  const plain = (res.headers.get('content-type') ?? '').startsWith('text/plain');
  return plain && text !== '' ? text : refusedText(res.status);
}

/**
 * Creates the save logic of one autosave field (ported from legacy feedback.js). The field is pending from the first
 * keystroke until the server holds its current text; it saves after a pause in typing (debounceMs), at once on
 * flush, and by beacon when the page goes away. One request is out at a time. An older response never clears a newer
 * pending state; a failure stays red, with the server's reason, until the next success. The pause never resends a text
 * whose save failed; an explicit flush (blur, Done, leaving the page) does. Saves are plain requests, not keepalive:
 * browsers refuse keepalive bodies over 64 KiB, and a chapter is often longer.
 * @param opts url and field name to post to (`field=<name>&value=<text>`), the text the server holds now, the pause
 *   before saving (800 ms) and how long "saved" shows (1500 ms); compose turns the box's text into the value that is
 *   posted (one paragraph into the whole text, say; the field's states still compare the box's own text); extra adds
 *   fields to every post, read as each one goes out (the step the text is based on, say); onSaved reads a successful
 *   answer before the next save is sent (the step to base the next one on); fetch and beacon can be replaced for tests
 */
export function createAutosave(opts: {
  url: string;
  field: string;
  initial: string;
  debounceMs?: number;
  savedMs?: number;
  compose?: (value: string) => string;
  extra?: () => Record<string, string>;
  onSaved?: (res: Response) => void | Promise<void>;
  fetch?: typeof fetch;
  beacon?: (url: string, body: URLSearchParams) => boolean;
}): Autosave {
  const debounceMs = opts.debounceMs ?? 800;
  const savedMs = opts.savedMs ?? 1500;
  const send = opts.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const beacon = opts.beacon ?? ((url: string, body: URLSearchParams) => navigator.sendBeacon(url, body));
  const listeners = new Set<() => void>();

  let state: AutosaveState = 'idle';
  let error: string | null = null;
  /** What the box holds. */
  let current = opts.initial;
  /** What the server holds, as far as we know. */
  let saved = opts.initial;
  /** The text whose save failed last; the pause does not retry it until the text changes, a flush does. */
  let failedValue: string | null = null;
  let sending = false;
  /** discard() is waiting for a save already out: nothing more is sent meanwhile. */
  let discarding = false;
  let pause: ReturnType<typeof setTimeout> | undefined;
  let fade: ReturnType<typeof setTimeout> | undefined;
  /** Saves run one after another on this chain. */
  let chain: Promise<void> = Promise.resolve();

  /** Sets state and error, notifies on a change, and schedules the fade of "saved". */
  function set(next: AutosaveState, nextError: string | null): void {
    clearTimeout(fade);
    const changed = next !== state || nextError !== error;
    state = next;
    error = nextError;
    if (next === 'saved') {
      fade = setTimeout(() => {
        if (state === 'saved') set('idle', error);
      }, savedMs);
    }
    if (changed) for (const fn of [...listeners]) fn();
  }

  /** Stops the pause timer. */
  function stopPause(): void {
    clearTimeout(pause);
    pause = undefined;
  }

  /** The form body of a save of value. */
  const bodyOf = (value: string) => new URLSearchParams({ field: opts.field, value: opts.compose ? opts.compose(value) : value, ...(opts.extra?.() ?? {}) });

  /**
   * Sends the box's text, unless the server holds it already or (without retry) its save just failed.
   * @param retry send it even when the same text just failed (an explicit flush)
   */
  async function sendCurrent(retry: boolean): Promise<void> {
    if (discarding) return;
    const value = current;
    if (value === saved) {
      // Typed back to what the server holds while an earlier save was out: nothing left to save.
      if (state === 'pending') set('idle', null);
      return;
    }
    if (value === failedValue && !retry) {
      set('failed', error);
      return;
    }
    sending = true;
    set('pending', error);
    let reason: string | null = null;
    try {
      const res = await send(opts.url, { method: 'POST', body: bodyOf(value) });
      if (!res.ok) reason = await reasonOf(res);
      else {
        try {
          await opts.onSaved?.(res);
        } catch {
          // the save landed; only its answer could not be read
        }
      }
    } catch {
      reason = SAVE_FAILED_TEXT;
    }
    sending = false;
    if (reason === null) {
      saved = value;
      failedValue = null;
    } else {
      failedValue = value;
    }
    // Newer text typed meanwhile keeps the field pending; its own save settles it.
    if (current !== value && !discarding) {
      set('pending', reason);
      if (pause === undefined) void save();
      return;
    }
    if (reason === null) set('saved', null);
    else set('failed', reason);
  }

  /**
   * Queues a save of whatever the box holds when its turn comes.
   * @param retry also resend a text whose save failed (an explicit flush); the pause does not
   */
  function save(retry = false): Promise<void> {
    stopPause();
    chain = chain.then(() => sendCurrent(retry));
    return chain;
  }

  return {
    get state() {
      return state;
    },
    get error() {
      return error;
    },
    input(value) {
      current = value;
      stopPause();
      if (!sending && value === saved) {
        if (state !== 'saved') set('idle', null);
        return;
      }
      pause = setTimeout(() => {
        pause = undefined;
        void save();
      }, debounceMs);
      set('pending', error);
    },
    async flush() {
      await save(true);
      return current === saved;
    },
    flushOnUnload() {
      if (current === saved) return;
      stopPause();
      if (beacon(opts.url, bodyOf(current))) {
        saved = current;
        failedValue = null;
        set('saved', null);
      } else {
        // refused (over the beacon's size limit, say): a plain request may still make it; the field's sessionStorage
        // handoff (keepUnsent) carries the text to the next page in any case
        void save(true);
      }
    },
    markSaved(value) {
      stopPause();
      current = value;
      saved = value;
      failedValue = null;
      set('saved', null);
    },
    async discard() {
      stopPause();
      discarding = true;
      try {
        await chain; // a save already out lands first
      } finally {
        discarding = false;
      }
      stopPause();
      const dropped = current;
      current = saved;
      failedValue = null;
      set('idle', null);
      return () => {
        // typed since, or the server holds it already: nothing to bring back
        if (current === saved && dropped !== saved) this.input(dropped);
      };
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/** How long text handed to a beacon is offered to the next page, in milliseconds. */
export const UNSENT_MS = 10_000;
const UNSENT_PREFIX = 'openquire:unsent:';

/** The session store, or undefined where there is none (server, tests). */
const session = (): Storage | undefined => (typeof sessionStorage === 'undefined' ? undefined : sessionStorage);

/**
 * Remembers the text a field handed to a beacon as the page went away. The beacon can land after the next page was
 * already served the old text; that page then shows this text instead (and saves it again) — see takeUnsent.
 * @param key the field's url and name
 * @param value the text
 * @param now the current time (ms)
 * @param storage where to keep it (sessionStorage)
 */
export function keepUnsent(key: string, value: string, now = Date.now(), storage = session()): void {
  try {
    storage?.setItem(UNSENT_PREFIX + key, JSON.stringify({ value, at: now }));
  } catch {
    // not kept: the beacon alone carries it
  }
}

/**
 * Takes (and clears) the text keepUnsent kept for a field, if it is no older than UNSENT_MS.
 * @param key the field's url and name
 * @param now the current time (ms)
 * @param storage where it was kept (sessionStorage)
 * @returns the text, or null
 */
export function takeUnsent(key: string, now = Date.now(), storage = session()): string | null {
  try {
    const raw = storage?.getItem(UNSENT_PREFIX + key);
    storage?.removeItem(UNSENT_PREFIX + key);
    const kept: unknown = raw ? JSON.parse(raw) : null;
    if (!kept || typeof kept !== 'object') return null;
    const { value, at } = kept as { value?: unknown; at?: unknown };
    return typeof value === 'string' && typeof at === 'number' && now >= at && now - at <= UNSENT_MS ? value : null;
  } catch {
    return null;
  }
}
