/** The one export of Svelte's client runtime the follower harness uses; the package ships no types for it. */
declare module 'svelte/internal/client' {
  /** Runs every effect that is due now. */
  export function flush(): void;
}
