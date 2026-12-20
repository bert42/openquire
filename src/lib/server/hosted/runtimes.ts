import type { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config';
import { createData } from '../data';
import { openDb } from '../db';
import { makeCodec, setKeyCodec } from '../policy/keys';
import { cachedSize, setLimits } from '../policy/limits';
import { resolveHost, setConnectionLimits, setOutboundPolicy } from '../policy/outbound';
import { setTrial } from '../policy/trial';
import type { Runtime } from '../runtime';
import { pruneEvents, makeThrottle, recordEvent } from './events';
import { trialPolicyFor } from './trial';
import { countRun, directoryBytes, refreshUsage } from './usage';
import { abandonRuns, abortRuns, hasLiveRuns, markInterrupted, tidyOnOpen } from '../workbench/generations';

/** A user id: 20 characters of a-z0-9, so it is always one plain directory name under users/. */
export const USER_ID = /^[a-z0-9]{20}$/;
/** How long a runtime may go unused before closeIdle closes it. */
const IDLE_MS = 15 * 60_000;
/** How often the idle sweep runs closeIdle. */
export const IDLE_SWEEP_MS = 60_000;
const SWEEP_KEY = Symbol.for('openquire.hosted.idle-sweep');
/** The start of a deleted account's directory name under users/ (deleteAccount renames it so before removing it). */
export const DELETED_PREFIX = '.deleted-';
/** The idle sweep removes old events and deleted accounts' leftover directories at most this often. */
const PRUNE_EVERY_MS = 60 * 60_000;
/** One `limit` event per kind per account per minute. */
const limitThrottle = makeThrottle(60_000);

/** Model-list fetches one account may make per hour (cache misses only), apart from the explicit connection tests. */
export const MODEL_LISTS_PER_HOUR = 60;
/** How long a fetched model list is kept per connection. */
export const MODEL_LIST_CACHE_MS = 10 * 60_000;
/**
 * The only environment variables a user's data layer may read: none of them a secret. The data layer reads the
 * environment for the starters on offer (OPENQUIRE_STARTERS) and for a connection's key named by variable, which hosted
 * mode refuses; so the server's own variables (OPENQUIRE_MASTER_KEY among them) never reach it.
 */
export const DATA_ENV_KEYS = ['OPENQUIRE_STARTERS'] as const;

/**
 * The environment handed to a user's data layer: only DATA_ENV_KEYS, copied from the process environment.
 * @param env the process environment
 */
export function dataEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  return Object.fromEntries(DATA_ENV_KEYS.filter((k) => env[k] !== undefined).map((k) => [k, env[k]]));
}

/** Re-exported: where the size of a user's directory is measured. */
export { directoryBytes };

type Entry = { rt: Runtime; lastUsed: number; accountId: string; accounts: Database; dir: string };
const CACHE_KEY = Symbol.for('openquire.hosted.runtimes');
/** Open user runtimes by database path, shared by every instance of this module (Vite can load it more than once). */
const cache = ((globalThis as Record<symbol, unknown>)[CACHE_KEY] ??= new Map<string, Entry>()) as Map<string, Entry>;

/**
 * Runs a bookkeeping write (an event, a count, a usage refresh) that must never break what it records: an error (the
 * account may be gone) is logged.
 * @param fn the write
 */
function noteSafely(fn: () => void): void {
  try {
    fn();
  } catch (e) {
    console.error(e);
  }
}

/**
 * The runtime of one user: their own database at <dataDir>/users/<userId>/openquire.db. The first call creates the
 * directory, opens and migrates the database (backup first, as in local mode), marks generations a crash or restart
 * left running as interrupted, sets the database's outbound policy (the allow list from the config, the system resolver),
 * connection limits (tests, model lists and their cache), account limits (the counts, sizes and runs; the directory's size
 * is measured at most every 10 seconds) and key codec (the master key, this user id), and free-trial policy (the operator's trial, or none; the person's counters
 * live in the accounts database, keyed by their address), and builds the
 * facade over an environment holding only DATA_ENV_KEYS; later calls return the same runtime until closeIdle closes it.
 * Each call counts as a use. When anything fails after the database was opened, it is closed again and nothing is cached.
 * @param config the hosted config
 * @param userId the account id
 * @param email the account's address (the free trial is counted per person)
 * @param accounts the accounts database the free-trial counters live in
 * @throws Error when the config is not hosted, the user id is not 20 characters of a-z0-9 or the email is blank
 */
export function userRuntime(config: Config, userId: string, email: string, accounts: Database): Runtime {
  if (!config.hosted) throw new Error('A user runtime needs the hosted config');
  if (!USER_ID.test(userId)) throw new Error('Not a valid user id');
  if (!email.trim()) throw new Error("A user runtime needs the account's email");
  const dir = join(config.hosted.dataDir, 'users', userId);
  const path = join(dir, 'openquire.db');
  const now = Date.now();
  const existing = cache.get(path);
  if (existing) {
    existing.lastUsed = now;
    return existing.rt;
  }
  const created = !existsSync(dir);
  mkdirSync(dir, { recursive: true });
  let db: Database;
  let rt: Runtime;
  try {
    db = openDb(path);
  } catch (e) {
    // a directory this call made, and nothing was opened in it: leave no trace
    if (created) rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  try {
    markInterrupted(db);
    tidyOnOpen(db);
    setOutboundPolicy(db, { allow: config.hosted.allowOutbound, resolve: resolveHost });
    setKeyCodec(db, makeCodec(config.hosted.masterKey, userId));
    const { limits } = config.hosted;
    setLimits(db, {
      ...limits,
      usedBytes: cachedSize(() => directoryBytes(dir)),
      refused: (what) => {
        if (limitThrottle(`${userId}:${what}`)) noteSafely(() => recordEvent(accounts, { kind: 'limit', accountId: userId, detail: what }));
      },
      started: () => noteSafely(() => countRun(accounts, userId)),
    });
    setConnectionLimits(db, { testsPerHour: config.hosted.connectionTestsPerHour, listsPerHour: MODEL_LISTS_PER_HOUR, listCacheMs: MODEL_LIST_CACHE_MS });
    setTrial(db, trialPolicyFor(accounts, config.hosted.trial, email));
    rt = { config, data: createData(db, dataEnv(process.env)), db };
  } catch (e) {
    db.close();
    // the directory is this call's own (it was made here and the database in it is not kept): remove it again
    if (created) rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  cache.set(path, { rt, lastUsed: now, accountId: userId, accounts, dir });
  return rt;
}

/**
 * Stops the user's live runs, closes their database and forgets the runtime; no-op when not cached. A run stopped here
 * writes nothing more to the database (abandonRuns), so nothing reopens or recreates the user's files.
 * @param config the hosted config
 * @param userId the account id
 */
export function dropRuntime(config: Config, userId: string): void {
  if (!config.hosted || !USER_ID.test(userId)) return;
  const path = join(config.hosted.dataDir, 'users', userId, 'openquire.db');
  const entry = cache.get(path);
  if (!entry) return;
  cache.delete(path);
  abandonRuns(entry.rt.db);
  try {
    entry.rt.db.close();
  } catch (e) {
    console.error(e);
  }
}

/**
 * Whether a runtime has work that must not be cut off: a generation running in this process (its stream subscribers
 * only exist while it runs).
 * @param rt the runtime
 */
export function hasLiveWork(rt: Runtime): boolean {
  return hasLiveRuns(rt.db);
}

/**
 * Applies what the operator did from another process (the admin tool) to the runtimes this process has open, for the
 * accounts of one accounts database: a runtime whose account row is gone is dropped (its runs abandoned, its database
 * closed); one whose account is suspended has its live runs stopped the normal way (partial text kept) and stays open.
 * The idle sweep runs it every minute.
 * @param accounts the accounts database whose accounts are checked (runtimes opened with another are left alone)
 * @returns how many runtimes were dropped and how many had runs stopped
 */
export function checkAccounts(accounts: Database): { dropped: number; stopped: number } {
  let dropped = 0;
  let stopped = 0;
  for (const entry of [...cache.values()]) {
    if (entry.accounts !== accounts) continue;
    const row = accounts.query('SELECT status FROM accounts WHERE id = ?').get(entry.accountId) as { status: string } | null;
    if (!row) {
      dropRuntime(entry.rt.config, entry.accountId);
      dropped++;
    } else if (row.status === 'suspended' && abortRuns(entry.rt.db) > 0) {
      stopped++;
    }
  }
  return { dropped, stopped };
}

/**
 * Closes the cached runtimes that have gone unused for 15 minutes and have no live work. A closed user's next
 * userRuntime opens their database again.
 * @param now the current time
 * @returns how many runtimes were closed
 */
export function closeIdle(now: Date = new Date()): number {
  let closed = 0;
  for (const [path, entry] of cache) {
    if (now.getTime() - entry.lastUsed < IDLE_MS || hasLiveWork(entry.rt)) continue;
    cache.delete(path);
    noteSafely(() => {
      // an account that is gone (deleted while its runtime was open) has no usage row to keep
      if (entry.accounts.query('SELECT 1 FROM accounts WHERE id = ?').get(entry.accountId)) refreshUsage(entry.accounts, entry.accountId, entry.rt.db, entry.dir, now);
    });
    try {
      entry.rt.db.close();
    } catch (e) {
      console.error(e);
    }
    closed++;
  }
  return closed;
}

/**
 * Removes every `users/.deleted-*` directory: what a deletion whose removal failed left behind. Each failure is logged.
 * @param dataDir the hosted data directory
 * @returns how many were removed
 */
export function removeDeleted(dataDir: string): number {
  const users = join(dataDir, 'users');
  let names: string[];
  try {
    names = readdirSync(users);
  } catch {
    return 0; // no users/ yet
  }
  let removed = 0;
  for (const name of names) {
    if (!name.startsWith(DELETED_PREFIX)) continue;
    try {
      rmSync(join(users, name), { recursive: true, force: true });
      removed++;
    } catch (e) {
      console.error(e);
    }
  }
  return removed;
}

/**
 * Starts the idle sweep: every minute checkAccounts (given the accounts database) and closeIdle, and at most once an hour removing events older than 90 days (given the
 * accounts database) and deleted accounts' leftover directories (given the data directory, see removeDeleted). Started once per process (the timer is kept on globalThis, so a module Vite loads twice still starts
 * one), and unref'd, so it never keeps the process alive on its own.
 * @param accounts the accounts database whose old events are pruned (none: no pruning)
 * @param dataDir the data directory whose users/.deleted-* directories are removed (none: no removal)
 * @returns the sweep's timer (the same one on every call)
 */
export function startIdleSweep(accounts?: Database, dataDir?: string): ReturnType<typeof setInterval> {
  const slot = globalThis as unknown as Record<symbol, ReturnType<typeof setInterval> | undefined>;
  const running = slot[SWEEP_KEY];
  if (running) return running;
  let lastPrune = 0;
  const timer = setInterval(() => {
    if (accounts) noteSafely(() => checkAccounts(accounts));
    try {
      closeIdle();
    } catch (e) {
      console.error(e);
    }
    if (Date.now() - lastPrune >= PRUNE_EVERY_MS) {
      lastPrune = Date.now();
      if (accounts) noteSafely(() => pruneEvents(accounts));
      if (dataDir) noteSafely(() => removeDeleted(dataDir));
    }
  }, IDLE_SWEEP_MS);
  timer.unref();
  slot[SWEEP_KEY] = timer;
  return timer;
}
