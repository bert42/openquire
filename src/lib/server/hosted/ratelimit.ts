/** A sliding-window rate limiter (one minute unless given another window), per key. */
export type RateLimiter = {
  /**
   * Counts one request for a key.
   * @param key who is asking (an account id)
   * @param now the current time in ms
   * @returns true when it is within the limit (and counted); false when the key already made the limit in the window
   */
  hit(key: string, now?: number): boolean;
};

/**
 * A rate limiter allowing `perMinute` requests per key in any sliding window (a minute by default). Keys that have been
 * quiet for a window are forgotten, so the memory held follows the accounts active now.
 * @param perMinute the limit per window
 * @param windowMs the window, in ms
 */
export function makeRateLimiter(perMinute: number, windowMs = 60_000): RateLimiter {
  const seen = new Map<string, number[]>();
  let swept = -Infinity;
  return {
    hit(key, now = Date.now()) {
      if (now - swept >= windowMs) {
        swept = now;
        for (const [k, times] of seen) if (now - times[times.length - 1]! >= windowMs) seen.delete(k);
      }
      const recent = (seen.get(key) ?? []).filter((t) => now - t < windowMs);
      if (recent.length >= perMinute) {
        seen.set(key, recent);
        return false;
      }
      recent.push(now);
      seen.set(key, recent);
      return true;
    },
  };
}
