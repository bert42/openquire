import type { Database } from 'bun:sqlite';

/** What an event says happened: a sign-up, a refused sign-up, an account limit hit, a request flood, a user's data that could not be opened. */
export type EventKind = 'signup' | 'signup-refused' | 'limit' | 'rate-limit' | 'broken';

/** One row of the events table. Events hold no story text. */
export type EventRow = { id: number; at: string; kind: EventKind; accountId: string | null; email: string | null; address: string | null; detail: string | null };

/** Events (they hold addresses) are kept this long. */
const KEEP_MS = 90 * 86_400_000;

/**
 * Records one event.
 * @param adb the accounts database
 * @param e the kind and what is known about it
 * @param now the time of the event
 */
export function recordEvent(adb: Database, e: { kind: EventKind; accountId?: string; email?: string; address?: string; detail?: string }, now: Date = new Date()): void {
  adb
    .query('INSERT INTO events (at, kind, account_id, email, address, detail) VALUES (?, ?, ?, ?, ?, ?)')
    .run(now.toISOString(), e.kind, e.accountId ?? null, e.email ?? null, e.address ?? null, e.detail ?? null);
}

/**
 * A throttle for recording events: passes the first call per key and the next only after the interval. Kept in memory,
 * so it is per process; keys whose interval is over are dropped at most once per interval, so it stays small.
 * @param ms the interval
 * @param now the clock, in ms
 * @returns a function that says whether this call for a key may record
 */
export function makeThrottle(ms: number, now: () => number = Date.now): (key: string) => boolean {
  const last = new Map<string, number>();
  let prunedAt = now();
  return (key) => {
    const t = now();
    // at most once per interval, drop the keys whose interval is over: the map holds only recent keys
    if (t - prunedAt >= ms) {
      for (const [k, at] of last) if (t - at >= ms) last.delete(k);
      prunedAt = t;
    }
    const before = last.get(key);
    if (before !== undefined && t - before < ms) return false;
    last.set(key, t);
    return true;
  };
}

/**
 * The newest events first, optionally of one account and/or one kind.
 * @param adb the accounts database
 * @param where the account and kind to filter by (both optional)
 * @param limit the most rows to return
 */
export function recentEvents(adb: Database, where: { accountId?: string; kind?: EventKind }, limit: number): EventRow[] {
  const clauses: string[] = [];
  const args: string[] = [];
  if (where.accountId !== undefined) {
    clauses.push('account_id = ?');
    args.push(where.accountId);
  }
  if (where.kind !== undefined) {
    clauses.push('kind = ?');
    args.push(where.kind);
  }
  const sql = `SELECT id, at, kind, account_id AS accountId, email, address, detail FROM events${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`;
  return adb.query(sql).all(...args, limit) as EventRow[];
}

/**
 * Removes the events older than 90 days.
 * @param adb the accounts database
 * @param now the current time
 * @returns how many were removed
 */
export function pruneEvents(adb: Database, now: Date = new Date()): number {
  return adb.query('DELETE FROM events WHERE at < ?').run(new Date(now.getTime() - KEEP_MS).toISOString()).changes;
}
