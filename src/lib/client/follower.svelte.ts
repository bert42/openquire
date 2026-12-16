import { createGenerationStream, type EndStatus } from './stream.svelte';

export type { EndStatus } from './stream.svelte';

/** The run the loaded page data knows about: its generation and whether the server still runs it. */
export type StoredRun = { id: number; live: boolean };

/** One page's view of its generation runs: the stream of the one being followed, and what the page should show. */
export type Follower = {
  /** The text streamed so far (empty when nothing is followed). */
  readonly content: string;
  /** The reasoning streamed so far. */
  readonly reasoning: string;
  /** A run is going on: streaming, being re-read after its end, or live on the server and not given up on. */
  readonly live: boolean;
  /** The lost-connection sentence while the stored run is still live but the stream gave up on it; else null. */
  readonly error: string | null;
  /**
   * Follows a run an action has just started, before the page data has been re-read. Each run is attached once.
   * @param id the run's generation
   */
  follow(id: number): void;
  /** Stops the followed (or stored live) run. Resolves 'fail' when the abort request failed (network error or non-2xx). */
  stop(): Promise<'fail' | void>;
};

/**
 * Follows the generation runs of one page or block: the wiring every page that starts a run needs around the
 * generation stream. The loaded page data says which run is live (`stored`); a live one is attached at once (a reload,
 * or coming back to the page) and each run only once, while `follow` picks up a run an action has just started. When
 * the stream ends, `refresh` re-reads the page data (so the stored result shows, never the streamed buffer) and then
 * `onEnd` hears how it ended. While nothing runs any more the followed run is forgotten, since the database may give
 * the next run the same id; never while the stream itself is live, since `follow` runs before the re-read page data
 * says the new run is live. The stream is detached when the component goes away.
 *
 * Call it during component initialisation (it sets up an effect), like `$state`.
 * @param opts.stored the run the loaded page data knows about (a reactive getter), or null
 * @param opts.refresh re-reads the page data once the run has ended
 * @param opts.onEnd called after that re-read, with how the run ended
 */
export function createFollower(opts: {
  stored: () => StoredRun | null;
  refresh: () => Promise<void>;
  onEnd?: (status: EndStatus) => void;
}): Follower {
  const stream = createGenerationStream();
  /** The run being followed (or last followed). Not reactive: nothing shows it, and the effect must not track it. */
  let followed: number | null = null;
  /** The stream has ended and the page data is being re-read. */
  let refreshing = $state(false);

  const storedLive = $derived(opts.stored()?.live === true);
  const live = $derived(stream.live || refreshing || (storedLive && stream.error === null));
  const error = $derived(!live && storedLive ? stream.error : null);

  /**
   * The stream ended: re-read the page data, then report the end.
   * @param status how the run ended
   */
  async function ended(status: EndStatus): Promise<void> {
    refreshing = true;
    try {
      await opts.refresh();
    } finally {
      refreshing = false;
    }
    opts.onEnd?.(status);
  }

  /**
   * Attaches to a run's stream, once per run.
   * @param id the run's generation
   */
  function follow(id: number): void {
    if (id === followed) return;
    followed = id;
    stream.attach(id, (status) => void ended(status));
  }

  $effect(() => {
    const run = opts.stored();
    if (run?.live) {
      follow(run.id);
      return;
    }
    // nothing runs: forget the last run (the database may give the next one the same id), unless the stream is
    // still on one an action has just started, or its end is still being re-read
    if (!stream.live && !refreshing) followed = null;
  });

  // the component goes away: stop following without reporting an end
  $effect(() => () => stream.detach());

  return {
    get content() {
      return stream.content;
    },
    get reasoning() {
      return stream.reasoning;
    },
    get live() {
      return live;
    },
    get error() {
      return error;
    },
    follow,
    async stop() {
      const run = opts.stored();
      const id = followed ?? (run?.live ? run.id : null);
      if (id === null) return;
      const res = await fetch(`/api/generations/${id}/abort`, { method: 'POST' }).catch(() => null);
      return res?.ok ? undefined : 'fail';
    },
  };
}
