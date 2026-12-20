import { Database } from 'bun:sqlite';
import { createHash, randomBytes, randomInt } from 'node:crypto';

/** A person who signed in at least once by an emailed link. */
export type Account = {
  id: string;
  email: string;
  createdAt: string;
  confirmedAt: string | null;
  lastSeenAt: string | null;
  status: 'active' | 'suspended';
};

const LINK_MS = 20 * 60_000;
const SESSION_MS = 30 * 86_400_000;
/** A session's expiry is pushed out again when it has less than this left. */
const RENEW_BELOW_MS = SESSION_MS - 86_400_000;
const SEEN_EVERY_MS = 60_000;
const EMAIL_MAX = 254;

/** Ordered migrations; index + 1 is the PRAGMA user_version after applying. */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    confirmed_at TEXT,
    last_seen_at TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
    address_group TEXT
  );
  CREATE TABLE sign_in_links (
    token_hash TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    address_group TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT
  );
  CREATE INDEX sign_in_links_email ON sign_in_links (email, created_at);
  CREATE INDEX sign_in_links_group ON sign_in_links (address_group, created_at);
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX sessions_account ON sessions (account_id);
  `,
  `
  CREATE TABLE trial_use (
    trial_key TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('brainstorm', 'chapter')),
    attempts INTEGER NOT NULL DEFAULT 0,
    live_since TEXT,
    reserved INTEGER NOT NULL DEFAULT 0,
    reserved_day TEXT,
    run_token TEXT,
    used_at TEXT,
    PRIMARY KEY (trial_key, kind)
  );
  CREATE TABLE trial_days (
    day TEXT PRIMARY KEY,
    tokens INTEGER NOT NULL DEFAULT 0,
    calls INTEGER NOT NULL DEFAULT 0
  );
  `,
  `
  CREATE TABLE events (id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, account_id TEXT, email TEXT, address TEXT, detail TEXT);
  CREATE INDEX events_at ON events (at);
  CREATE INDEX events_account ON events (account_id, at);
  CREATE TABLE usage (
    account_id TEXT PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
    stories INTEGER NOT NULL,
    chapters INTEGER NOT NULL,
    characters INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    refreshed_at TEXT NOT NULL
  );
  CREATE TABLE usage_days (
    account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    requests INTEGER NOT NULL DEFAULT 0,
    runs INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, day)
  );
  CREATE TABLE audit (id INTEGER PRIMARY KEY, at TEXT NOT NULL, action TEXT NOT NULL, account_id TEXT NOT NULL, reason TEXT);
  `,
  // the free editor check is a third trial kind: trial_use is rebuilt with the wider CHECK, its rows kept
  `
  CREATE TABLE trial_use_new (
    trial_key TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('brainstorm', 'chapter', 'check')),
    attempts INTEGER NOT NULL DEFAULT 0,
    live_since TEXT,
    reserved INTEGER NOT NULL DEFAULT 0,
    reserved_day TEXT,
    run_token TEXT,
    used_at TEXT,
    PRIMARY KEY (trial_key, kind)
  );
  INSERT INTO trial_use_new (trial_key, kind, attempts, live_since, reserved, reserved_day, run_token, used_at)
    SELECT trial_key, kind, attempts, live_since, reserved, reserved_day, run_token, used_at FROM trial_use;
  DROP TABLE trial_use;
  ALTER TABLE trial_use_new RENAME TO trial_use;
  `,
];

/**
 * Opens (creating if needed) the accounts database (WAL, synchronous NORMAL, a 5-second busy wait) and applies any
 * migrations it has not had yet.
 * @param path file path, or ':memory:'
 * @returns the open database
 */
export function openAccounts(path: string): Database {
  const db = new Database(path, { create: true });
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  // with WAL, NORMAL is safe against corruption and only a power loss can lose the last commits
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA foreign_keys = ON');
  // another process (the admin tool) writes here too: wait for its lock instead of failing at once
  db.exec('PRAGMA busy_timeout = 5000');
  const current = (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v] as string);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    })();
  }
  return db;
}

/**
 * Cleans an email address for storage and comparison.
 * @param raw what the person typed
 * @returns trimmed, lower-cased address, or null when it is not plausibly an address
 */
export function normaliseEmail(raw: string): string | null {
  const e = raw.trim().toLowerCase();
  if (e.length === 0 || e.length > EMAIL_MAX || /\s/.test(e)) return null;
  const parts = e.split('@');
  if (parts.length !== 2) return null;
  const local = parts[0];
  const domain = parts[1];
  if (!local || !domain || !domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) return null;
  return e;
}

/**
 * Hashes a secret token for storage, so the database never holds a usable one.
 * @param token the raw token
 * @returns hex SHA-256
 */
function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Makes a new account id: 20 random characters from a-z0-9 (it is also the user's directory name). Uses randomInt, so no modulo bias.
 * @returns the id
 */
function newAccountId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let id = '';
  for (let i = 0; i < 20; i++) id += alphabet[randomInt(alphabet.length)];
  return id;
}

/**
 * Makes a fresh random token.
 * @returns 256 bits, URL-safe
 */
function newToken(): string {
  return randomBytes(32).toString('base64url');
}

type AccountRow = {
  id: string; email: string; created_at: string; confirmed_at: string | null; last_seen_at: string | null; status: 'active' | 'suspended';
};

/**
 * Converts a database row to an Account.
 * @param r the row
 * @returns the account
 */
function toAccount(r: AccountRow): Account {
  return { id: r.id, email: r.email, createdAt: r.created_at, confirmedAt: r.confirmed_at, lastSeenAt: r.last_seen_at, status: r.status };
}

/**
 * Records a one-time sign-in link for an address. Does not create an account.
 * @param db accounts database
 * @param email the address (normalised here; throws if it is not one)
 * @param now the time of issue
 * @param addressGroup the visitor's address group (/24 or /64), recorded for limits
 * @returns the raw token to put in the mailed link; only its hash is stored
 */
export function issueLink(db: Database, email: string, now: Date = new Date(), addressGroup?: string): { token: string } {
  const clean = normaliseEmail(email);
  if (!clean) throw new Error('That does not look like an email address');
  const token = newToken();
  db.query('INSERT INTO sign_in_links (token_hash, email, address_group, created_at, expires_at) VALUES (?, ?, ?, ?, ?)').run(
    hash(token), clean, addressGroup ?? null, now.toISOString(), new Date(now.getTime() + LINK_MS).toISOString(),
  );
  return { token };
}

/**
 * Uses a sign-in link: creates the account if the address is new, confirms it, and starts a session.
 * @param db accounts database
 * @param token the raw token from the link
 * @param now the time of use
 * @param addressGroup the visitor's address group, recorded on a newly created account
 * @returns the account and a raw session token, or null for an unknown, used or expired link
 */
export function redeemLink(db: Database, token: string, now: Date = new Date(), addressGroup?: string): { account: Account; session: string } | null {
  return db.transaction(() => {
    const link = db.query('SELECT email, expires_at, used_at FROM sign_in_links WHERE token_hash = ?').get(hash(token)) as
      { email: string; expires_at: string; used_at: string | null } | null;
    if (!link || link.used_at || link.expires_at <= now.toISOString()) return null;
    const t = now.toISOString();
    db.query('UPDATE sign_in_links SET used_at = ? WHERE token_hash = ?').run(t, hash(token));
    let row = db.query('SELECT * FROM accounts WHERE email = ?').get(link.email) as AccountRow | null;
    if (!row) {
      const id = newAccountId();
      db.query('INSERT INTO accounts (id, email, created_at, confirmed_at, address_group) VALUES (?, ?, ?, ?, ?)').run(id, link.email, t, t, addressGroup ?? null);
    } else if (!row.confirmed_at) {
      db.query('UPDATE accounts SET confirmed_at = ? WHERE id = ?').run(t, row.id);
    }
    row = db.query('SELECT * FROM accounts WHERE email = ?').get(link.email) as AccountRow;
    const session = newToken();
    db.query('INSERT INTO sessions (token_hash, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
      hash(session), row.id, t, new Date(now.getTime() + SESSION_MS).toISOString(),
    );
    return { account: toAccount(row), session };
  })();
}

/**
 * Removes a sign-in link that never went out (its mail could not be sent), so it does not count against the limits.
 * @param db accounts database
 * @param token the raw token
 */
export function dropLink(db: Database, token: string): void {
  db.query('DELETE FROM sign_in_links WHERE token_hash = ?').run(hash(token));
}

/**
 * Looks at a sign-in link without using it: whose it is and whether that address already has an account. Changes nothing.
 * @param db accounts database
 * @param token the raw token from the link
 * @param now the time of the look
 * @returns the link's address and whether it has an account, or null for an unknown, used or expired link
 */
export function linkState(db: Database, token: string, now: Date = new Date()): { email: string; hasAccount: boolean } | null {
  const link = db.query('SELECT email, expires_at, used_at FROM sign_in_links WHERE token_hash = ?').get(hash(token)) as
    { email: string; expires_at: string; used_at: string | null } | null;
  if (!link || link.used_at || link.expires_at <= now.toISOString()) return null;
  return { email: link.email, hasAccount: db.query('SELECT 1 FROM accounts WHERE email = ?').get(link.email) !== null };
}

/**
 * Finds the account a session belongs to. Pushes the expiry out to 30 days once a day has passed, and notes
 * the visit at most once a minute.
 * @param db accounts database
 * @param session the raw session token (from the cookie)
 * @param now the time of the request
 * @returns the account, or null for an unknown or expired session
 */
export function sessionAccount(db: Database, session: string, now: Date = new Date()): Account | null {
  const h = hash(session);
  const s = db.query('SELECT account_id, expires_at FROM sessions WHERE token_hash = ?').get(h) as { account_id: string; expires_at: string } | null;
  if (!s) return null;
  const t = now.toISOString();
  if (s.expires_at <= t) {
    db.query('DELETE FROM sessions WHERE token_hash = ?').run(h);
    return null;
  }
  if (Date.parse(s.expires_at) - now.getTime() < RENEW_BELOW_MS) {
    db.query('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(new Date(now.getTime() + SESSION_MS).toISOString(), h);
  }
  const row = db.query('SELECT * FROM accounts WHERE id = ?').get(s.account_id) as AccountRow | null;
  if (!row) return null;
  if (!row.last_seen_at || now.getTime() - Date.parse(row.last_seen_at) >= SEEN_EVERY_MS) {
    db.query('UPDATE accounts SET last_seen_at = ? WHERE id = ?').run(t, row.id);
    row.last_seen_at = t;
  }
  return toAccount(row);
}

/**
 * One account by its id.
 * @param db accounts database
 * @param id the account id
 * @returns the account, or null when there is none
 */
export function accountById(db: Database, id: string): Account | null {
  const row = db.query('SELECT * FROM accounts WHERE id = ?').get(id) as AccountRow | null;
  return row ? toAccount(row) : null;
}

/**
 * Ends one session.
 * @param db accounts database
 * @param session the raw session token
 */
export function endSession(db: Database, session: string): void {
  db.query('DELETE FROM sessions WHERE token_hash = ?').run(hash(session));
}

/**
 * Ends every session of one account ("Sign out everywhere").
 * @param db accounts database
 * @param accountId the account
 */
export function endAllSessions(db: Database, accountId: string): void {
  db.query('DELETE FROM sessions WHERE account_id = ?').run(accountId);
}

/**
 * Counts sign-in links issued since a time, for rate limits.
 * @param db accounts database
 * @param where an address, an address group, or both (both must match)
 * @param since start of the window
 * @returns how many links
 */
export function countLinks(db: Database, where: { email?: string; addressGroup?: string }, since: Date): number {
  const conds = ['created_at >= ?'];
  const args: string[] = [since.toISOString()];
  if (where.email !== undefined) { conds.push('email = ?'); args.push(where.email); }
  if (where.addressGroup !== undefined) { conds.push('address_group = ?'); args.push(where.addressGroup); }
  return (db.query(`SELECT COUNT(*) n FROM sign_in_links WHERE ${conds.join(' AND ')}`).get(...args) as { n: number }).n;
}

/**
 * Counts accounts created since a time from one address group, for sign-up limits.
 * @param db accounts database
 * @param addressGroup the /24 or /64 group
 * @param since start of the window
 * @returns how many accounts
 */
export function countNewAccounts(db: Database, addressGroup: string, since: Date): number {
  return (db.query('SELECT COUNT(*) n FROM accounts WHERE address_group = ? AND created_at >= ?').get(addressGroup, since.toISOString()) as { n: number }).n;
}
