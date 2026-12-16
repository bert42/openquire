import { Database } from 'bun:sqlite';
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { hostedMode, type Config } from '../config';
import { renderStoryHtml } from '../export/html';
import { KeyUnreadable, makeCodec, SEALED_PREFIX } from '../policy/keys';
import type { ChapterRow } from '../storyline/repo';
import type { StoryRow } from '../stories/repo';
import { normaliseEmail, openAccounts } from './accounts';
import { deleteAccount } from './delete';
import { recentEvents, type EventRow } from './events';
import type { Hosted } from './request';

/** Re-exported for the admin script, which imports only this module and the config. */
export type { Hosted };
import { DELETED_PREFIX, USER_ID } from './runtimes';
import { trialToday } from './trial';
import { directoryBytes } from './usage';

/** Said when an address has no account. */
export const NO_ACCOUNT_TEXT = 'No account with that address.';
/** Said by peek when a user database is from a schema too old to list (its owner's next sign-in migrates it). */
export const OLD_DATA_TEXT = "This account's data is from an older version and cannot be listed until its owner signs in again.";
/** Said where a reason is required and none (or a blank one) was given. */
export const NO_REASON_TEXT = 'Give a reason: --reason "…"';
const DAY = 86_400_000;
/** How many lines `users --top` shows. */
const TOP = 20;
/** How many events `user` shows. */
const USER_EVENTS = 30;
/** `--broken` looks back this far. */
const BROKEN_MS = 30 * DAY;

/** An address that has no account (the operator typed an unknown one). */
export class NoAccount extends Error {
  /** Says only that there is no account with that address. */
  constructor() {
    super(NO_ACCOUNT_TEXT);
    this.name = 'NoAccount';
  }
}

/** One account as the operator sees it: its numbers, never any text of it. */
export type UserLine = {
  email: string;
  id: string;
  status: 'active' | 'suspended';
  createdAt: string;
  lastSeenAt: string | null;
  stories: number;
  characters: number;
  bytes: number;
  requestsToday: number;
  runsToday: number;
};

/**
 * The admin tool's hosted state: the config and the existing accounts database (opened like the server does). Creates
 * nothing: a missing accounts database means OPENQUIRE_DATA points elsewhere.
 * @param config the hosted config (loadConfig)
 * @throws Error when the config is not hosted, or "No accounts database at <path>: check OPENQUIRE_DATA." when there is none
 */
export function adminState(config: Config): Hosted {
  if (!config.hosted) throw new Error('The admin tool needs the hosted config');
  const path = join(config.hosted.dataDir, 'accounts.db');
  if (!existsSync(path)) throw new Error(`No accounts database at ${path}: check OPENQUIRE_DATA.`);
  return { config: hostedMode(config), accounts: openAccounts(path) };
}

/**
 * The UTC day of a moment, as YYYY-MM-DD.
 * @param now the moment
 */
function dayOf(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Checks a reason is given and not blank.
 * @param reason the reason
 * @returns the trimmed reason
 * @throws Error (NO_REASON_TEXT) when it is blank
 */
function needReason(reason: string | undefined): string {
  const r = (reason ?? '').trim();
  if (!r) throw new Error(NO_REASON_TEXT);
  return r;
}

/**
 * The account id of an address.
 * @param h the hosted state
 * @param email the address as typed (normalised here)
 * @throws NoAccount when there is no account with that address
 */
function accountIdOf(h: Hosted, email: string): string {
  const clean = normaliseEmail(email);
  const row = clean ? (h.accounts.query('SELECT id FROM accounts WHERE email = ?').get(clean) as { id: string } | null) : null;
  if (!row) throw new NoAccount();
  return row.id;
}

/**
 * Writes one audit row (it never holds an address).
 * @param h the hosted state
 * @param action what was done
 * @param accountId to which account (`*` for all)
 * @param reason the operator's reason
 * @param now when
 */
function writeAudit(h: Hosted, action: string, accountId: string, reason: string, now: Date): void {
  h.accounts.query('INSERT INTO audit (at, action, account_id, reason) VALUES (?, ?, ?, ?)').run(now.toISOString(), action, accountId, reason);
}

/**
 * The service in numbers: accounts (confirmed, suspended), accounts seen in the last day, week and month, the free
 * trial's use today, the size of the whole data directory, and orphans: `users/<id>` directories with no account row
 * (a deletion whose rename failed; never removed automatically).
 * @param h the hosted state
 * @param now the current time
 */
export function stats(h: Hosted, now: Date = new Date()): { accounts: number; confirmed: number; suspended: number; active: { day: number; week: number; month: number }; trialToday: { calls: number; tokens: number }; diskBytes: number; orphans: number } {
  const n = (sql: string, ...args: string[]) => (h.accounts.query(sql).get(...args) as { n: number }).n;
  const seenSince = (ms: number) => n('SELECT COUNT(*) n FROM accounts WHERE last_seen_at >= ?', new Date(now.getTime() - ms).toISOString());
  const { calls, tokens } = trialToday(h.accounts, now);
  const dataDir = h.config.hosted.dataDir;
  return {
    accounts: n('SELECT COUNT(*) n FROM accounts'),
    confirmed: n('SELECT COUNT(*) n FROM accounts WHERE confirmed_at IS NOT NULL'),
    suspended: n("SELECT COUNT(*) n FROM accounts WHERE status = 'suspended'"),
    active: { day: seenSince(DAY), week: seenSince(7 * DAY), month: seenSince(30 * DAY) },
    trialToday: { calls, tokens },
    diskBytes: existsSync(dataDir) ? directoryBytes(dataDir) : 0,
    orphans: userDirs(h).filter((id) => !h.accounts.query('SELECT 1 FROM accounts WHERE id = ?').get(id)).length,
  };
}

/**
 * The user directories under users/ (names that are user ids; not the `.deleted-` leftovers), sorted.
 * @param h the hosted state
 */
function userDirs(h: Hosted): string[] {
  const root = join(h.config.hosted.dataDir, 'users');
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((name) => USER_ID.test(name) && !name.startsWith(DELETED_PREFIX))
    .sort();
}

/** The columns of a UserLine, read from the accounts, the last usage measurement and today's counts. */
const USER_LINE_SQL = `SELECT a.email, a.id, a.status, a.created_at AS createdAt, a.last_seen_at AS lastSeenAt,
  COALESCE(u.stories, 0) AS stories, COALESCE(u.characters, 0) AS characters, COALESCE(u.bytes, 0) AS bytes,
  COALESCE(d.requests, 0) AS requestsToday, COALESCE(d.runs, 0) AS runsToday
  FROM accounts a LEFT JOIN usage u ON u.account_id = a.id LEFT JOIN usage_days d ON d.account_id = a.id AND d.day = ?`;

/**
 * The accounts, newest first; or the 20 highest by size, characters, or today's requests or runs; optionally only those
 * created since a day and/or those with a `broken` event in the last 30 days.
 * @param h the hosted state
 * @param opts since: created on or after; top: which number to rank by; broken: only accounts whose data failed to open
 * @param now the current time (its UTC day is "today")
 */
export function users(h: Hosted, opts: { since?: Date; top?: 'size' | 'characters' | 'requests' | 'runs'; broken?: boolean }, now: Date = new Date()): UserLine[] {
  const where: string[] = [];
  const args: string[] = [dayOf(now)];
  if (opts.since) {
    where.push('a.created_at >= ?');
    args.push(opts.since.toISOString());
  }
  if (opts.broken) {
    where.push("a.id IN (SELECT account_id FROM events WHERE kind = 'broken' AND at >= ?)");
    args.push(new Date(now.getTime() - BROKEN_MS).toISOString());
  }
  const order = { size: 'bytes', characters: 'characters', requests: 'requestsToday', runs: 'runsToday' } as const;
  const sql = `${USER_LINE_SQL}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ${opts.top ? `${order[opts.top]} DESC, ` : ''}a.created_at DESC, a.id${opts.top ? ` LIMIT ${TOP}` : ''}`;
  return h.accounts.query(sql).all(...args) as UserLine[];
}

/**
 * Addresses that were sent a sign-in link and have no account (the mail may not have arrived), latest first.
 * @param h the hosted state
 */
export function stuck(h: Hosted): { email: string; links: number; lastSentAt: string }[] {
  return h.accounts
    .query('SELECT email, COUNT(*) AS links, MAX(created_at) AS lastSentAt FROM sign_in_links WHERE email NOT IN (SELECT email FROM accounts) GROUP BY email ORDER BY lastSentAt DESC, email')
    .all() as { email: string; links: number; lastSentAt: string }[];
}

/**
 * One account's line and its 30 newest events.
 * @param h the hosted state
 * @param email the address (normalised here)
 * @param now the current time (its UTC day is "today")
 * @returns null when there is no account with that address
 */
export function user(h: Hosted, email: string, now: Date = new Date()): { line: UserLine; events: EventRow[] } | null {
  const clean = normaliseEmail(email);
  if (!clean) return null;
  const line = h.accounts.query(`${USER_LINE_SQL} WHERE a.email = ?`).get(dayOf(now), clean) as UserLine | null;
  if (!line) return null;
  return { line, events: recentEvents(h.accounts, { accountId: line.id }, USER_EVENTS) };
}

/**
 * Looks into one account's data for support: its stories (place in creation order, title, live chapters, words) and its
 * characters' names; with `story`, also writes that story's HTML export to `out` (default ./peek-<id>-<n>.html). The
 * audit row (with the reason) is written before anything is read. The database is opened read-only, never through
 * openDb or userRuntime, so it is neither changed nor migrated (an account with no database yet shows nothing). The
 * export is written readable by its owner only (0600).
 * @param h the hosted state
 * @param email the address
 * @param opts story: which story to export (its n); out: where; reason: why (required)
 * @param now the time of the look
 * @throws NoAccount for an unknown address; Error for a blank reason, a story number not in the list, or OLD_DATA_TEXT
 *   for a database whose schema is too old to list
 */
export function peek(h: Hosted, email: string, opts: { story?: number; out?: string; reason: string }, now: Date = new Date()): { stories: { n: number; title: string; chapters: number; words: number }[]; characters: string[]; wrote: string | null } {
  const reason = needReason(opts.reason);
  const id = accountIdOf(h, email);
  writeAudit(h, 'peek', id, reason, now);
  const path = join(h.config.hosted.dataDir, 'users', id, 'openquire.db');
  if (!existsSync(path)) {
    if (opts.story !== undefined) throw new Error(`There is no story ${opts.story}.`);
    return { stories: [], characters: [], wrote: null };
  }
  const db = new Database(path, { readonly: true });
  try {
    const live = (storyId: number) =>
      db.query('SELECT id, story_id, position, title, body, origin, deleted_at, pov_character_id FROM chapters WHERE story_id = ? AND deleted_at IS NULL ORDER BY position').all(storyId) as ChapterRow[];
    const words = (text: string) => text.split(/\s+/).filter((w) => w !== '').length;
    let rows: StoryRow[];
    let list: { n: number; title: string; chapters: number; words: number }[];
    let names: string[];
    try {
      rows = db.query('SELECT * FROM stories WHERE owner_id = 1 ORDER BY id').all() as StoryRow[];
      list = rows.map((s, i) => {
        const cs = live(s.id);
        return { n: i + 1, title: s.title, chapters: cs.length, words: cs.reduce((sum, c) => sum + words(c.body), 0) };
      });
      names = (db.query('SELECT name FROM characters WHERE owner_id = 1 ORDER BY id').all() as { name: string }[]).map((r) => r.name);
    } catch (e) {
      // an older schema (a column or table it does not have yet) cannot be read with today's queries
      if (/no such (column|table)/.test((e as Error).message)) throw new Error(OLD_DATA_TEXT);
      throw e;
    }
    let wrote: string | null = null;
    if (opts.story !== undefined) {
      const story = rows[opts.story - 1];
      if (!Number.isInteger(opts.story) || !story) throw new Error(`There is no story ${opts.story}.`);
      wrote = resolve(opts.out ?? `peek-${id}-${opts.story}.html`);
      writeFileSync(wrote, renderStoryHtml(story, live(story.id)), { mode: 0o600 });
      chmodSync(wrote, 0o600); // also when the file was there before
    }
    return { stories: list, characters: names, wrote };
  } finally {
    db.close();
  }
}

/**
 * Suspends or unsuspends an account and writes the audit row. Sessions are kept: a suspended account may still sign in,
 * see its account page and download its data.
 * @param h the hosted state
 * @param email the address
 * @param suspended true to suspend, false to lift it
 * @param reason why (required)
 * @param now when
 * @throws NoAccount for an unknown address; Error for a blank reason
 */
export function setSuspended(h: Hosted, email: string, suspended: boolean, reason: string, now: Date = new Date()): void {
  const why = needReason(reason);
  const id = accountIdOf(h, email);
  h.accounts.transaction(() => {
    h.accounts.query('UPDATE accounts SET status = ? WHERE id = ?').run(suspended ? 'suspended' : 'active', id);
    writeAudit(h, suspended ? 'suspend' : 'unsuspend', id, why, now);
  })();
}

/**
 * Deletes an account for good, as the operator (deleteAccount with `delete` and the reason).
 * @param h the hosted state
 * @param email the address
 * @param reason why (required)
 * @param now when
 * @throws NoAccount for an unknown address; Error for a blank reason or a failed deletion
 */
export function removeAccount(h: Hosted, email: string, reason: string, now: Date = new Date()): void {
  const why = needReason(reason);
  deleteAccount(h, accountIdOf(h, email), 'delete', why, now);
}

/**
 * Reads a new master key from a file: the base64 of exactly 32 bytes (surrounding white space ignored), checked like
 * the master key itself.
 * @param path the file
 * @throws Error in plain words when the file cannot be read or does not hold 32 bytes
 */
export function readNewKeyFile(path: string): Uint8Array {
  let text: string;
  try {
    text = readFileSync(path, 'utf8').trim();
  } catch {
    throw new Error(`The new key file cannot be read (${path})`);
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw new Error('The new key file must hold the base64 of exactly 32 bytes');
  const bytes = Buffer.from(text, 'base64');
  if (bytes.length !== 32) throw new Error(`The new key file must hold the base64 of exactly 32 bytes (got ${bytes.length})`);
  return new Uint8Array(bytes);
}

/**
 * Re-seals every stored API key under a new master key; run with the server stopped. For each user database (one
 * transaction each), every `connections.api_key` sealed (`enc:v1:`) is opened: one that already opens with the new key
 * is counted alreadyNew and left; one that opens with the current key is sealed again with the new one (the user id as
 * associated data); one that opens with neither is listed unreadable and left. Plain values are not touched. So a run
 * stopped halfway can simply be run again. A user database that cannot be opened, is locked or has no connections
 * table is listed under failed and the run goes on. One audit row (`rotate-master-key`, account `*`, the counts) is
 * always written, also when the run stops on an error.
 * @param h the hosted state (its config holds the current key)
 * @param newKey the new 32-byte key
 * @param now when
 * @throws Error when the new key is not 32 bytes
 */
export function rotateMasterKey(
  h: Hosted,
  newKey: Uint8Array,
  now: Date = new Date(),
): { users: number; rewritten: number; alreadyNew: number; unreadable: { userId: string; connectionId: number }[]; failed: { userId: string; error: string }[] } {
  const oldKey = h.config.hosted.masterKey;
  makeCodec(newKey, 'check'); // throws for a key that is not 32 bytes
  const root = join(h.config.hosted.dataDir, 'users');
  const result = { users: 0, rewritten: 0, alreadyNew: 0, unreadable: [] as { userId: string; connectionId: number }[], failed: [] as { userId: string; error: string }[] };
  try {
    for (const userId of userDirs(h)) {
      const path = join(root, userId, 'openquire.db');
      if (!existsSync(path)) continue;
      try {
        rotateOne(path, userId, makeCodec(oldKey, userId), makeCodec(newKey, userId), result);
        result.users++;
      } catch (e) {
        result.failed.push({ userId, error: e instanceof Error ? e.message : String(e) });
      }
    }
  } finally {
    writeAudit(
      h,
      'rotate-master-key',
      '*',
      `users ${result.users}, rewritten ${result.rewritten}, already new ${result.alreadyNew}, unreadable ${result.unreadable.length}, failed ${result.failed.length}`,
      now,
    );
  }
  return result;
}

/**
 * Re-seals one user's stored keys in one transaction (see rotateMasterKey), adding to the counts. The counts change
 * only when the transaction commits.
 * @param path the user's database file
 * @param userId the user
 * @param before the codec of the current key
 * @param after the codec of the new key
 * @param result the running counts
 * @throws Error when the database cannot be opened, is locked or has no connections table
 */
function rotateOne(
  path: string,
  userId: string,
  before: ReturnType<typeof makeCodec>,
  after: ReturnType<typeof makeCodec>,
  result: { rewritten: number; alreadyNew: number; unreadable: { userId: string; connectionId: number }[] },
): void {
  const db = new Database(path, { readwrite: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const counts = db.transaction(() => {
      const c = { rewritten: 0, alreadyNew: 0, unreadable: [] as { userId: string; connectionId: number }[] };
      const rows = db.query('SELECT id, api_key AS key FROM connections WHERE api_key IS NOT NULL ORDER BY id').all() as { id: number; key: string }[];
      const update = db.query('UPDATE connections SET api_key = ? WHERE id = ?');
      for (const row of rows) {
        if (!row.key.startsWith(SEALED_PREFIX)) continue;
        if (opens(after, row.key) !== null) {
          c.alreadyNew++;
          continue;
        }
        const plain = opens(before, row.key);
        if (plain === null) {
          c.unreadable.push({ userId, connectionId: row.id });
          continue;
        }
        update.run(after.seal(plain), row.id);
        c.rewritten++;
      }
      return c;
    })();
    result.rewritten += counts.rewritten;
    result.alreadyNew += counts.alreadyNew;
    result.unreadable.push(...counts.unreadable);
  } finally {
    db.close();
  }
}

/**
 * What a sealed value holds under a codec.
 * @param codec the codec
 * @param stored the sealed value
 * @returns the plain key, or null when it does not open with this codec
 */
function opens(codec: ReturnType<typeof makeCodec>, stored: string): string | null {
  try {
    return codec.open(stored);
  } catch (e) {
    if (e instanceof KeyUnreadable) return null;
    throw e;
  }
}
