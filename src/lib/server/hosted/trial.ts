import type { Database } from 'bun:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import type { TrialConfig } from '../config';
import type { Conn } from '../llm/client';
import { TRIAL_ATTEMPTS, budgetRefusal, needsKeyRefusal, trialRefusal, type TrialKind, type TrialPolicy, type TrialState } from '../policy/trial';

/** A run whose live_since is older than this is ignored: the process that held it died. */
const LIVE_MS = 15 * 60_000;
const KINDS: TrialKind[] = ['brainstorm', 'chapter', 'check'];

type Row = { attempts: number; live_since: string | null; reserved: number; reserved_day: string | null; used_at: string | null; run_token: string | null };

/**
 * One trial per person: the address lower-cased, the local part cut at the first +, and for gmail.com and googlemail.com
 * the dots removed from the local part and the domain written gmail.com.
 * @param email the account's address
 */
export function trialKey(email: string): string {
  const [rawLocal = '', rawDomain = ''] = email.trim().toLowerCase().split('@');
  const cut = rawLocal.split('+')[0] ?? '';
  let local = cut === '' ? rawLocal : cut;
  let domain = rawDomain;
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.replaceAll('.', '');
    domain = 'gmail.com';
  }
  return `${local}@${domain}`;
}

/**
 * What the trial record is kept under: a hash of the trial key, so the record can outlive the account without keeping
 * the address.
 * @param email the account's address
 * @returns 'sha256:' and the hex SHA-256 of 'openquire-trial:' and the trial key
 */
export function trialFingerprint(email: string): string {
  return `sha256:${createHash('sha256').update(`openquire-trial:${trialKey(email)}`).digest('hex')}`;
}

/**
 * The UTC day of a moment, as YYYY-MM-DD.
 * @param now the moment
 */
function dayOf(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Reads one counter row.
 * @param adb the accounts database
 * @param key the trial key
 * @param kind the kind
 */
function readRow(adb: Database, key: string, kind: TrialKind): Row | null {
  return adb.query('SELECT attempts, live_since, reserved, reserved_day, used_at, run_token FROM trial_use WHERE trial_key = ? AND kind = ?').get(key, kind) as Row | null;
}

/**
 * Whether a row has a run in flight (a live_since older than 15 minutes does not count).
 * @param row the row
 * @param now the current time
 */
function isLive(row: Row, now: Date): boolean {
  return row.live_since !== null && now.getTime() - Date.parse(row.live_since) < LIVE_MS;
}

/**
 * The state of one kind from its row.
 * @param row the row, or null when there is none
 * @param now the current time
 */
function stateOf(row: Row | null, now: Date): Exclude<TrialState, 'off'> {
  if (!row) return 'left';
  if (row.used_at !== null) return 'used';
  if (isLive(row, now)) return 'running';
  return row.attempts >= TRIAL_ATTEMPTS ? 'spent' : 'left';
}

/**
 * Where each kind stands for one person.
 * @param adb the accounts database
 * @param key the trial key (trialKey)
 * @param now the current time
 */
export function trialState(adb: Database, key: string, now: Date = new Date()): Record<TrialKind, Exclude<TrialState, 'off'>> {
  return {
    brainstorm: stateOf(readRow(adb, key, 'brainstorm'), now),
    chapter: stateOf(readRow(adb, key, 'chapter'), now),
    check: stateOf(readRow(adb, key, 'check'), now),
  };
}

/**
 * Starts a trial call in one transaction: refuses a used, running or spent kind, then a day whose budget the reserve
 * would pass; otherwise counts the attempt, marks it running and reserves the tokens against today. A run left live
 * past 15 minutes is given up first: its reserve is credited back on the day it was reserved.
 * @param adb the accounts database
 * @param key the trial key
 * @param kind the kind
 * @param reserve the tokens to reserve (the input estimate plus the output cap)
 * @param dailyTokens the day's budget
 * @param now the current time
 * @returns the run's token: only finishTrial with this token ends this run
 * @throws UserError the matching refusal (nothing is counted)
 */
export function beginTrial(adb: Database, key: string, kind: TrialKind, reserve: number, dailyTokens: number, now: Date = new Date()): string {
  adb.exec('BEGIN IMMEDIATE');
  try {
    adb.query('INSERT OR IGNORE INTO trial_use (trial_key, kind) VALUES (?, ?)').run(key, kind);
    const row = readRow(adb, key, kind)!;
    const token = randomBytes(12).toString('hex');
    const state = stateOf(row, now);
    if (state !== 'left') throw trialRefusal(kind, state);
    if (row.reserved_day !== null) adb.query('UPDATE trial_days SET tokens = MAX(0, tokens - ?) WHERE day = ?').run(row.reserved, row.reserved_day);
    const day = dayOf(now);
    const today = adb.query('SELECT tokens FROM trial_days WHERE day = ?').get(day) as { tokens: number } | null;
    if ((today?.tokens ?? 0) + reserve > dailyTokens) throw budgetRefusal();
    adb.query('INSERT INTO trial_days (day, tokens, calls) VALUES (?, ?, 1) ON CONFLICT (day) DO UPDATE SET tokens = tokens + excluded.tokens, calls = calls + 1').run(day, reserve);
    adb.query('UPDATE trial_use SET attempts = attempts + 1, live_since = ?, reserved = ?, reserved_day = ?, run_token = ? WHERE trial_key = ? AND kind = ?').run(now.toISOString(), reserve, day, token, key, kind);
    adb.exec('COMMIT');
    return token;
  } catch (e) {
    adb.exec('ROLLBACK');
    // the row inserted above rolled back with it, which is right: a refusal leaves no trace
    throw e;
  }
}

/**
 * Ends the call begun last for a kind: clears running, marks the kind used when it wrote text, and replaces the
 * reserve with what was used, on the day it was reserved. A run given up as stale (its token is no longer the row's,
 * and its reserve was credited back when the newer one began) still counts: it marks the kind used when it wrote text
 * and adds its tokens to today, but leaves the newer run's running mark, token and reserve alone.
 * @param adb the accounts database
 * @param key the trial key
 * @param kind the kind
 * @param token the token beginTrial returned for this run
 * @param result whether text was written, and the tokens used
 * @param now the current time
 */
export function finishTrial(adb: Database, key: string, kind: TrialKind, token: string, result: { text: boolean; tokens: number }, now: Date = new Date()): void {
  adb.transaction(() => {
    const row = readRow(adb, key, kind);
    if (!row) return;
    if (row.run_token !== token) {
      if (result.text) adb.query('UPDATE trial_use SET used_at = COALESCE(used_at, ?) WHERE trial_key = ? AND kind = ?').run(now.toISOString(), key, kind);
      adb.query('INSERT INTO trial_days (day, tokens, calls) VALUES (?, ?, 0) ON CONFLICT (day) DO UPDATE SET tokens = tokens + excluded.tokens').run(dayOf(now), result.tokens);
      return;
    }
    if (row.reserved_day !== null) adb.query('UPDATE trial_days SET tokens = MAX(0, tokens - ? + ?) WHERE day = ?').run(row.reserved, result.tokens, row.reserved_day);
    adb.query('UPDATE trial_use SET live_since = NULL, reserved = 0, reserved_day = NULL, run_token = NULL, used_at = CASE WHEN ? THEN ? ELSE used_at END WHERE trial_key = ? AND kind = ?').run(result.text ? 1 : 0, now.toISOString(), key, kind);
  }).immediate();
}

/**
 * Gives back every trial run still marked running. Called once when the server starts: a run marked running then was
 * cut off by the stop of the process that held it, through no doing of its user. Its attempt is not counted, its
 * reserve is credited back on the day it was reserved, and the kind is free to run again at once (not after the
 * 15 minutes a stale run waits). Only for the one server process: the admin tool must not call it beside a live server.
 * @param adb the accounts database
 * @returns how many runs were given back
 */
export function releaseTrialRuns(adb: Database): number {
  return adb
    .transaction(() => {
      const live = adb.query('SELECT trial_key, kind, reserved, reserved_day FROM trial_use WHERE live_since IS NOT NULL').all() as { trial_key: string; kind: string; reserved: number; reserved_day: string | null }[];
      for (const row of live) {
        if (row.reserved_day !== null) adb.query('UPDATE trial_days SET tokens = MAX(0, tokens - ?) WHERE day = ?').run(row.reserved, row.reserved_day);
        adb
          .query('UPDATE trial_use SET attempts = MAX(0, attempts - 1), live_since = NULL, reserved = 0, reserved_day = NULL, run_token = NULL WHERE trial_key = ? AND kind = ?')
          .run(row.trial_key, row.kind);
      }
      return live.length;
    })
    .immediate();
}

/**
 * What the shared key has spent today (UTC): reserved or used tokens, and calls begun.
 * @param adb the accounts database
 * @param now the current time
 */
export function trialToday(adb: Database, now: Date = new Date()): { tokens: number; calls: number } {
  return (adb.query('SELECT tokens, calls FROM trial_days WHERE day = ?').get(dayOf(now)) as { tokens: number; calls: number } | null) ?? { tokens: 0, calls: 0 };
}

/**
 * The trial policy of one person for their database: the operator's shared connection (trusted, so not held to the rule
 * for user-typed addresses) and counters in the accounts database. Without a trial every state is 'off'.
 * @param adb the accounts database
 * @param trial the trial config, or null when the operator set none
 * @param email the account's address
 */
export function trialPolicyFor(adb: Database, trial: TrialConfig | null, email: string): TrialPolicy {
  const key = trialFingerprint(email);
  if (!trial) {
    return {
      conn: null,
      model: '',
      editorModel: '',
      reasoningEffort: 'off',
      maxTokens: { brainstorm: 0, chapter: 0, check: 0 },
      inputTokens: 0,
      state: () => ({ brainstorm: 'off', chapter: 'off', check: 'off' }),
      begin: () => {
        throw needsKeyRefusal();
      },
      finish: () => {},
    };
  }
  const conn: Conn = { name: 'Free trial', baseUrl: trial.baseUrl, apiKey: trial.apiKey, timeoutMs: 120_000, extraHeaders: {}, trusted: true };
  return {
    conn,
    model: trial.model,
    editorModel: trial.editorModel,
    reasoningEffort: trial.reasoningEffort,
    maxTokens: { brainstorm: trial.brainstormTokens, chapter: trial.chapterTokens, check: trial.checkTokens },
    inputTokens: trial.inputTokens,
    state: () => trialState(adb, key),
    begin: (kind, reserve) => beginTrial(adb, key, kind, reserve, trial.dailyTokens),
    finish: (kind, token, result) => finishTrial(adb, key, kind, token, result),
  };
}
