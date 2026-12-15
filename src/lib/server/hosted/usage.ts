import type { Database } from 'bun:sqlite';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** What one account holds: counts and the size of its directory (never any text), and when that was measured. */
export type UsageRow = { accountId: string; stories: number; chapters: number; characters: number; bytes: number; refreshedAt: string };

/**
 * The size in bytes of everything under a directory (the user's database, its journal files and backups).
 * @param dir the directory
 */
export function directoryBytes(dir: string): number {
  let total = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    try {
      total += e.isDirectory() ? directoryBytes(p) : statSync(p).size;
    } catch {
      // a file that went away while counting adds nothing
    }
  }
  return total;
}

/**
 * The UTC day of a moment, as YYYY-MM-DD.
 * @param now the moment
 */
function dayOf(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Measures one account's data (stories, chapters not in the trash, characters, the directory's bytes) and replaces its
 * usage row. Counts and sizes only.
 * @param adb the accounts database
 * @param accountId the account
 * @param db the user's open database
 * @param dir the user's directory
 * @param now the time of the measurement
 */
export function refreshUsage(adb: Database, accountId: string, db: Database, dir: string, now: Date = new Date()): void {
  const count = (table: string, where = '1'): number => (db.query(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n;
  const stories = count('stories');
  const chapters = count('chapters', 'deleted_at IS NULL');
  const characters = count('characters');
  const bytes = directoryBytes(dir);
  adb
    .query(
      'INSERT INTO usage (account_id, stories, chapters, characters, bytes, refreshed_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (account_id) DO UPDATE SET stories = excluded.stories, chapters = excluded.chapters, characters = excluded.characters, bytes = excluded.bytes, refreshed_at = excluded.refreshed_at',
    )
    .run(accountId, stories, chapters, characters, bytes, now.toISOString());
}

/**
 * Adds one request to the account's count for today (UTC). An account that is gone counts nothing.
 * @param adb the accounts database
 * @param accountId the account
 * @param now the time of the request
 */
export function countRequest(adb: Database, accountId: string, now: Date = new Date()): void {
  adb
    .query('INSERT INTO usage_days (account_id, day, requests) SELECT id, ?, 1 FROM accounts WHERE id = ? ON CONFLICT (account_id, day) DO UPDATE SET requests = requests + 1')
    .run(dayOf(now), accountId);
}

/**
 * Adds one started run to the account's count for today (UTC). An account that is gone counts nothing.
 * @param adb the accounts database
 * @param accountId the account
 * @param now the time the run started
 */
export function countRun(adb: Database, accountId: string, now: Date = new Date()): void {
  adb
    .query('INSERT INTO usage_days (account_id, day, runs) SELECT id, ?, 1 FROM accounts WHERE id = ? ON CONFLICT (account_id, day) DO UPDATE SET runs = runs + 1')
    .run(dayOf(now), accountId);
}

/**
 * The account's last measured usage (null before the first) and today's requests and runs.
 * @param adb the accounts database
 * @param accountId the account
 * @param now the current time (its UTC day is "today")
 */
export function usageOf(adb: Database, accountId: string, now: Date = new Date()): { usage: UsageRow | null; today: { requests: number; runs: number } } {
  const usage = adb
    .query('SELECT account_id AS accountId, stories, chapters, characters, bytes, refreshed_at AS refreshedAt FROM usage WHERE account_id = ?')
    .get(accountId) as UsageRow | null;
  const today = (adb.query('SELECT requests, runs FROM usage_days WHERE account_id = ? AND day = ?').get(accountId, dayOf(now)) as { requests: number; runs: number } | null) ?? { requests: 0, runs: 0 };
  return { usage, today };
}
