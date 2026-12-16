import { flushSync as flush } from './svelte-flush';
import { createFollower, type EndStatus, type Follower, type StoredRun } from '#lib/client/follower.svelte';

/** A follower set up as a component would set it up, with the page data's stored run as state the test changes. */
export type MountedFollower = {
  follower: Follower;
  /**
   * The page data now says this about its run (the effects run at once).
   * @param run the stored run, or null
   */
  setStored(run: StoredRun | null): void;
  /** Runs the effects that are due, as the browser would before the next frame. */
  flush(): void;
  /** The component goes away. */
  destroy(): void;
};

/**
 * Creates a follower inside an effect root, the stand-in for a component's initialisation and lifetime.
 * @param opts.refresh what re-reads the page data
 * @param opts.onEnd called after the re-read
 */
export function mountFollower(opts: { refresh: () => Promise<void>; onEnd?: (status: EndStatus) => void }): MountedFollower {
  let stored = $state<StoredRun | null>(null);
  let follower: Follower | undefined;
  const destroy = $effect.root(() => {
    follower = createFollower({ stored: () => stored, refresh: opts.refresh, onEnd: opts.onEnd });
  });
  flush();
  return {
    follower: follower!,
    setStored(run) {
      stored = run;
      flush();
    },
    flush,
    destroy,
  };
}
