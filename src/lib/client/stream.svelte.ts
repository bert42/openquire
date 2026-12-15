/** How a generation ended. */
export type EndStatus = 'done' | 'error' | 'aborted';

/** Wait before the one re-attach after the connection to a live stream fails. */
const RETRY_MS = 1000;
/** Shown when the stream cannot be reached again; the generation itself may well go on on the server. */
const LOST_TEXT = 'Lost the connection to OpenQuire. Reload the page to see the latest text.';

/** The live text of one generation as the page shows it. */
export type GenerationStream = {
  readonly content: string;
  readonly reasoning: string;
  readonly live: boolean;
  readonly error: string | null;
  attach(generationId: number, onEnd: (status: EndStatus) => void): void;
  detach(): void;
};

/**
 * Follows a generation's event stream (`/generations/<id>/stream`): `content` and `reasoning` grow with each delta while
 * `live`; the `end` event closes the connection, sets `error` (when it failed) and calls onEnd once. Each attach
 * starts from empty buffers, since the server replays everything streamed so far. When the connection fails while
 * live, it re-attaches after 1 s (the replay makes that safe); a re-attach that fails before delivering any event gives
 * up and reports an error, while one that delivers an event resets the count, so a long generation survives several
 * transient drops.
 */
export function createGenerationStream(): GenerationStream {
  let content = $state('');
  let reasoning = $state('');
  let live = $state(false);
  let error = $state<string | null>(null);

  let source: EventSource | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let target: { id: number; onEnd: (status: EndStatus) => void; retried: boolean } | null = null;

  /** Closes the connection and cancels a pending re-attach. */
  function close(): void {
    source?.close();
    source = null;
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }

  /** Ends following: not live any more, and onEnd is called (once). */
  function settle(status: EndStatus, reason: string | null): void {
    const done = target;
    close();
    target = null;
    live = false;
    error = reason;
    done?.onEnd(status);
  }

  /**
   * Opens the stream of the current target.
   * @param fresh whether the buffers are already empty; a re-attach empties them only when the replay starts
   */
  function open(fresh: boolean): void {
    if (!target) return;
    const es = new EventSource(`/generations/${target.id}/stream`);
    source = es;
    let replayed = fresh;
    es.addEventListener('delta', (e) => {
      if (source !== es) return;
      if (!replayed) {
        content = '';
        reasoning = '';
        replayed = true;
      }
      // this connection works: a later drop may re-attach once more
      if (target) target.retried = false;
      const d = JSON.parse((e as MessageEvent<string>).data) as { content?: string; reasoning?: string };
      if (d.content) content += d.content;
      if (d.reasoning) reasoning += d.reasoning;
    });
    es.addEventListener('end', (e) => {
      if (source !== es) return;
      const d = JSON.parse((e as MessageEvent<string>).data) as { status: EndStatus; error?: string };
      settle(d.status, d.error ?? null);
    });
    es.onerror = () => {
      if (source !== es || !target) return;
      // The browser would reconnect by itself, again and again: close it and re-attach once.
      close();
      if (target.retried) {
        settle('error', LOST_TEXT);
        return;
      }
      target.retried = true;
      retryTimer = setTimeout(() => open(false), RETRY_MS);
    };
  }

  return {
    get content() {
      return content;
    },
    get reasoning() {
      return reasoning;
    },
    get live() {
      return live;
    },
    get error() {
      return error;
    },
    /**
     * Starts following a generation (stopping any other first) from empty buffers.
     * @param generationId the generation to follow
     * @param onEnd called once when it ends (or when the stream cannot be reached again)
     */
    attach(generationId, onEnd) {
      close();
      content = '';
      reasoning = '';
      error = null;
      live = true;
      target = { id: generationId, onEnd, retried: false };
      open(true);
    },
    /** Stops following without reporting an end (the page goes away, say). */
    detach() {
      close();
      target = null;
      live = false;
    },
  };
}
