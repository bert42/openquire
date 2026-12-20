import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type Config, type TrialConfig } from '../src/lib/server/config';
import { openDb } from '../src/lib/server/db';
import { UserError } from '../src/lib/server/errors';
import { openAccounts } from '../src/lib/server/hosted/accounts';
import { userRuntime } from '../src/lib/server/hosted/runtimes';
import { beginTrial, finishTrial, releaseTrialRuns, trialFingerprint, trialKey, trialPolicyFor, trialState, trialToday } from '../src/lib/server/hosted/trial';
import { chatOnce, type ChatParams, type Conn } from '../src/lib/server/llm/client';
import { setOutboundPolicy } from '../src/lib/server/policy/outbound';
import { setTrial, trialOf } from '../src/lib/server/policy/trial';
import { closeAccounts } from './helpers/close-accounts';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';
import { startMockOpenAI } from './helpers/mock-openai';

setDefaultTimeout(20_000);
const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

const HOSTED = { OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: '/d', OPENQUIRE_ORIGIN: 'https://x.test', OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV };
const TRIAL_ENV = { OPENQUIRE_TRIAL_BASE_URL: 'https://llm.test/v1', OPENQUIRE_TRIAL_MODEL: 'tiny', OPENQUIRE_TRIAL_API_KEY: 'sk-trial' };
const TRIAL: TrialConfig = { baseUrl: 'https://llm.test/v1', apiKey: 'sk-trial', model: 'tiny', editorModel: 'tiny', reasoningEffort: 'off', brainstormTokens: 1500, chapterTokens: 2500, checkTokens: 2000, inputTokens: 8000, dailyTokens: 2_000_000 };
const BIG = 2_000_000;
const MIN = 60_000;

/** The refusal a call throws. */
function refusal(fn: () => void): UserError {
  try {
    fn();
  } catch (e) {
    return e as UserError;
  }
  throw new Error('expected a refusal');
}

/** The attempts counted for a key and kind. */
function attempts(adb: ReturnType<typeof openAccounts>, key: string, kind: string): number {
  return ((adb.query('SELECT attempts FROM trial_use WHERE trial_key = ? AND kind = ?').get(key, kind) as { attempts: number } | null)?.attempts) ?? 0;
}

test('config: no trial variables mean no trial; all three give the defaults', () => {
  expect(loadConfig(HOSTED).hosted?.trial).toBeNull();
  expect(loadConfig({ ...HOSTED, ...TRIAL_ENV }).hosted?.trial).toEqual(TRIAL);
});
test('config: a partial set stops the start; both key forms are refused', () => {
  expect(() => loadConfig({ ...HOSTED, OPENQUIRE_TRIAL_BASE_URL: 'https://llm.test/v1' })).toThrow(
    'Set OPENQUIRE_TRIAL_BASE_URL, OPENQUIRE_TRIAL_MODEL and a key (OPENQUIRE_TRIAL_API_KEY or OPENQUIRE_TRIAL_API_KEY_FILE) together, or none of them',
  );
  expect(() => loadConfig({ ...HOSTED, ...TRIAL_ENV, OPENQUIRE_TRIAL_API_KEY_FILE: '/k' })).toThrow('OPENQUIRE_TRIAL_API_KEY and OPENQUIRE_TRIAL_API_KEY_FILE');
});
test('config: a bad reasoning or number names its variable; the key file is read and trimmed', () => {
  expect(() => loadConfig({ ...HOSTED, ...TRIAL_ENV, OPENQUIRE_TRIAL_REASONING: 'loud' })).toThrow('OPENQUIRE_TRIAL_REASONING');
  expect(() => loadConfig({ ...HOSTED, ...TRIAL_ENV, OPENQUIRE_TRIAL_DAILY_TOKENS: '0' })).toThrow('OPENQUIRE_TRIAL_DAILY_TOKENS');
  const file = join(mkdtempSync(join(tmpdir(), 'oq-trial-')), 'key');
  writeFileSync(file, '  sk-from-file\n');
  const { OPENQUIRE_TRIAL_API_KEY: _drop, ...noKey } = TRIAL_ENV;
  const t = loadConfig({ ...HOSTED, ...noKey, OPENQUIRE_TRIAL_API_KEY_FILE: file, OPENQUIRE_TRIAL_REASONING: 'low' }).hosted?.trial;
  expect(t?.apiKey).toBe('sk-from-file');
  expect(t?.reasoningEffort).toBe('low');
});

test('trialKey: one person behind plus-addressing and gmail dots; an emptied local part keeps the address', () => {
  expect(trialKey('+Promo@Example.org')).toBe('+promo@example.org');
  expect(trialKey('A.B+x@Gmail.com')).toBe('ab@gmail.com');
  expect(trialKey('ab@googlemail.com')).toBe('ab@gmail.com');
  expect(trialKey('a.b+x@example.org')).toBe('a.b@example.org');
});

test('a fresh key has both kinds left; begin runs one, a second begin is refused running and counts nothing', () => {
  const adb = openAccounts(':memory:');
  expect(trialState(adb, 'k')).toEqual({ brainstorm: 'left', chapter: 'left', check: 'left' });
  beginTrial(adb, 'k', 'chapter', 100, BIG);
  expect(trialState(adb, 'k')).toEqual({ brainstorm: 'left', chapter: 'running', check: 'left' });
  const r = refusal(() => beginTrial(adb, 'k', 'chapter', 100, BIG));
  expect(r.message).toBe('The free trial is already writing for you. Wait for it to finish.');
  expect(r.status).toBe(409);
  expect(r.extra?.link).toEqual({ href: '/settings/connections', label: 'add a connection' });
  expect(attempts(adb, 'k', 'chapter')).toBe(1);
  beginTrial(adb, 'k', 'brainstorm', 100, BIG);
  expect(attempts(adb, 'k', 'brainstorm')).toBe(1);
});

test('text makes a kind used, and a used kind is refused with its sentence', () => {
  const adb = openAccounts(':memory:');
  const tc = beginTrial(adb, 'k', 'chapter', 100, BIG);
  finishTrial(adb, 'k', 'chapter', tc, { text: true, tokens: 50 });
  expect(trialState(adb, 'k').chapter).toBe('used');
  expect(refusal(() => beginTrial(adb, 'k', 'chapter', 100, BIG)).message).toBe('That was the free chapter. Add your own key to write more.');
  const tb = beginTrial(adb, 'k', 'brainstorm', 100, BIG);
  finishTrial(adb, 'k', 'brainstorm', tb, { text: true, tokens: 50 });
  expect(refusal(() => beginTrial(adb, 'k', 'brainstorm', 100, BIG)).message).toBe('That was the free brainstorm answer. Add your own key to ask more.');
});

test('three runs without text spend the kind; the fourth is refused', () => {
  const adb = openAccounts(':memory:');
  for (let i = 0; i < 3; i++) {
    const tok = beginTrial(adb, 'k', 'brainstorm', 100, BIG);
    finishTrial(adb, 'k', 'brainstorm', tok, { text: false, tokens: 0 });
    expect(trialState(adb, 'k').brainstorm).toBe(i < 2 ? 'left' : 'spent');
  }
  const r = refusal(() => beginTrial(adb, 'k', 'brainstorm', 100, BIG));
  expect(r.message).toBe('The free trial did not get an answer in 3 tries. Add your own key to go on.');
  expect(r.status).toBe(409);
});

test('a run left live for 16 minutes is ignored: the kind is left again, attempts kept', () => {
  const adb = openAccounts(':memory:');
  const t0 = new Date('2026-03-01T10:00:00Z');
  beginTrial(adb, 'k', 'chapter', 100, BIG, t0);
  expect(trialState(adb, 'k', new Date(t0.getTime() + 14 * MIN)).chapter).toBe('running');
  const later = new Date(t0.getTime() + 16 * MIN);
  expect(trialState(adb, 'k', later).chapter).toBe('left');
  expect(attempts(adb, 'k', 'chapter')).toBe(1);
  beginTrial(adb, 'k', 'chapter', 100, BIG, later);
  expect(attempts(adb, 'k', 'chapter')).toBe(2);
});

test('the daily budget: a reserve over it is refused without an attempt; finish settles on what was used', () => {
  const adb = openAccounts(':memory:');
  const ta = beginTrial(adb, 'a', 'chapter', 600, 1000);
  const r = refusal(() => beginTrial(adb, 'b', 'chapter', 600, 1000));
  expect(r.message).toBe('The free trial is used up for today. Add your own key, or come back tomorrow.');
  expect(r.status).toBe(429);
  expect(attempts(adb, 'b', 'chapter')).toBe(0);
  expect(trialState(adb, 'b').chapter).toBe('left');
  finishTrial(adb, 'a', 'chapter', ta, { text: true, tokens: 100 });
  expect(trialToday(adb)).toEqual({ tokens: 100, calls: 1 });
  beginTrial(adb, 'b', 'chapter', 600, 1000);
  expect(trialToday(adb)).toEqual({ tokens: 700, calls: 2 });
});

test('a run begun before midnight UTC settles on the day it was reserved', () => {
  const adb = openAccounts(':memory:');
  const before = new Date('2026-03-01T23:59:00Z');
  const after = new Date('2026-03-02T00:01:00Z');
  const tk = beginTrial(adb, 'k', 'chapter', 500, BIG, before);
  finishTrial(adb, 'k', 'chapter', tk, { text: true, tokens: 120 }, after);
  expect(trialToday(adb, before)).toEqual({ tokens: 120, calls: 1 });
  expect(trialToday(adb, after)).toEqual({ tokens: 0, calls: 0 });
});

test('trialPolicyFor: no trial is all off; a trial is a trusted connection acting on the person\'s key', () => {
  const adb = openAccounts(':memory:');
  const off = trialPolicyFor(adb, null, 'a@example.org');
  expect(off.conn).toBeNull();
  expect(off.state()).toEqual({ brainstorm: 'off', chapter: 'off', check: 'off' });
  const p = trialPolicyFor(adb, TRIAL, 'A.B+x@Gmail.com');
  expect(p.conn).toEqual({ name: 'Free trial', baseUrl: 'https://llm.test/v1', apiKey: 'sk-trial', timeoutMs: 120000, extraHeaders: {}, trusted: true });
  expect(p.maxTokens).toEqual({ brainstorm: 1500, chapter: 2500, check: 2000 });
  expect(p.model).toBe('tiny');
  expect(p.editorModel).toBe('tiny');
  expect(p.state()).toEqual({ brainstorm: 'left', chapter: 'left', check: 'left' });
  const tok = p.begin('chapter', 100);
  expect(p.state().chapter).toBe('running');
  expect(trialState(adb, trialFingerprint('ab@gmail.com')).chapter).toBe('running');
  p.finish('chapter', tok, { text: true, tokens: 10 });
  expect(trialPolicyFor(adb, TRIAL, 'ab@googlemail.com').state().chapter).toBe('used');
});

test('setTrial and trialOf round trip; an untouched database has none', () => {
  const db = openDb(':memory:');
  expect(trialOf(db)).toBeNull();
  const p = trialPolicyFor(openAccounts(':memory:'), null, 'a@example.org');
  setTrial(db, p);
  expect(trialOf(db)).toBe(p);
  setTrial(db, null);
  expect(trialOf(db)).toBeNull();
});

/** A hosted config over a fresh data directory, with or without a trial. */
function config(trial: boolean): Config {
  return loadConfig({ ...HOSTED, OPENQUIRE_DATA: mkdtempSync(join(tmpdir(), 'oq-trial-rt-')), ...(trial ? TRIAL_ENV : {}) });
}

test('userRuntime attaches a trial policy, with or without a configured trial', () => {
  const accounts = openAccounts(':memory:');
  const none = userRuntime(config(false), 'abcdefghij0123456789', 'a@example.org', accounts);
  expect(trialOf(none.db)?.conn).toBeNull();
  const some = userRuntime(config(true), 'abcdefghij0123456780', 'a@example.org', accounts);
  expect(trialOf(some.db)?.conn?.name).toBe('Free trial');
  expect(trialOf(some.db)?.state()).toEqual({ brainstorm: 'left', chapter: 'left', check: 'left' });
  expect(() => userRuntime(config(true), 'abcdefghij0123456781', '  ', accounts)).toThrow("A user runtime needs the account's email");
  closeAccounts(accounts);
});

test('llm client: a trusted connection skips the outbound rule; the same one untrusted is refused', async () => {
  const m = startMockOpenAI({ chat: () => ({ status: 200, json: { choices: [{ message: { content: 'hi' } }] } }) });
  stops.push(m.stop);
  const db = openDb(':memory:');
  setOutboundPolicy(db, { allow: [], resolve: async () => [] });
  const conn: Conn = { name: 'Free trial', baseUrl: m.url, apiKey: 'k', timeoutMs: 5000, extraHeaders: {} };
  const p: ChatParams = { model: 'm', messages: [{ role: 'user', content: 'x' }], temperature: 0.7, maxTokens: 10, reasoningEffort: 'off' };
  expect((await chatOnce({ ...conn, trusted: true }, p, db)).content).toBe('hi');
  await expect(chatOnce(conn, p, db)).rejects.toThrow('This address is not allowed here');
});

test('a stale run is given up: its reserve is credited back before the next begins', () => {
  const adb = openAccounts(':memory:');
  const t0 = new Date('2026-03-01T10:00:00Z');
  beginTrial(adb, 'k', 'chapter', 600, 1000, t0);
  const later = new Date(t0.getTime() + 16 * MIN);
  beginTrial(adb, 'k', 'chapter', 600, 1000, later);
  expect(trialToday(adb, later)).toEqual({ tokens: 600, calls: 2 });
});

test('a late finish of an older run counts but does not end a newer one', () => {
  const adb = openAccounts(':memory:');
  const t0 = new Date('2026-03-01T10:00:00Z');
  const later = new Date(t0.getTime() + 16 * MIN);
  const a = beginTrial(adb, 'k', 'chapter', 600, BIG, t0);
  const b = beginTrial(adb, 'k', 'chapter', 400, BIG, later);
  expect(a).not.toBe(b);
  finishTrial(adb, 'k', 'chapter', a, { text: true, tokens: 5 }, later);
  // the older run wrote text, so the kind is used; the newer run is still the row's run
  expect(trialState(adb, 'k', later).chapter).toBe('used');
  expect((adb.query("SELECT run_token FROM trial_use WHERE trial_key = 'k' AND kind = 'chapter'").get() as { run_token: string }).run_token).toBe(b);
  expect(trialToday(adb, later).tokens).toBe(400 + 5);
  finishTrial(adb, 'k', 'chapter', b, { text: true, tokens: 50 }, later);
  expect(trialState(adb, 'k', later).chapter).toBe('used');
  expect(trialToday(adb, later).tokens).toBe(5 + 50);
});

test('a refused begin leaves no attempt and no stray row (used, running, spent, budget)', () => {
  const adb = openAccounts(':memory:');
  const rows = () => (adb.query('SELECT COUNT(*) AS n FROM trial_use').get() as { n: number }).n;
  const used = beginTrial(adb, 'u', 'chapter', 10, BIG);
  finishTrial(adb, 'u', 'chapter', used, { text: true, tokens: 1 });
  beginTrial(adb, 'r', 'chapter', 10, BIG);
  for (let i = 0; i < 3; i++) finishTrial(adb, 's', 'chapter', beginTrial(adb, 's', 'chapter', 10, BIG), { text: false, tokens: 0 });
  const before = { rows: rows(), u: attempts(adb, 'u', 'chapter'), r: attempts(adb, 'r', 'chapter'), s: attempts(adb, 's', 'chapter'), today: trialToday(adb) };
  refusal(() => beginTrial(adb, 'u', 'chapter', 10, BIG));
  refusal(() => beginTrial(adb, 'r', 'chapter', 10, BIG));
  refusal(() => beginTrial(adb, 's', 'chapter', 10, BIG));
  refusal(() => beginTrial(adb, 'new', 'chapter', 10, 5));
  expect({ rows: rows(), u: attempts(adb, 'u', 'chapter'), r: attempts(adb, 'r', 'chapter'), s: attempts(adb, 's', 'chapter'), today: trialToday(adb) }).toEqual(before);
  expect(attempts(adb, 'new', 'chapter')).toBe(0);
});

test('config: an unreadable or empty key file stops the start', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oq-trial-'));
  const { OPENQUIRE_TRIAL_API_KEY: _drop, ...noKey } = TRIAL_ENV;
  expect(() => loadConfig({ ...HOSTED, ...noKey, OPENQUIRE_TRIAL_API_KEY_FILE: join(dir, 'missing') })).toThrow('OPENQUIRE_TRIAL_API_KEY_FILE could not be read');
  const empty = join(dir, 'empty');
  writeFileSync(empty, ' \n');
  expect(() => loadConfig({ ...HOSTED, ...noKey, OPENQUIRE_TRIAL_API_KEY_FILE: empty })).toThrow('OPENQUIRE_TRIAL_API_KEY_FILE is empty');
});

test('openAccounts waits for a busy database instead of failing at once', () => {
  const adb = openAccounts(':memory:');
  expect((adb.query('PRAGMA busy_timeout').get() as Record<string, number>)).toEqual({ timeout: 5000 });
});

test('a late finish of a run given up as stale still counts, and leaves the newer run alone', () => {
  const adb = openAccounts(':memory:');
  const t0 = new Date('2026-12-14T10:00:00Z');
  const t1 = new Date(t0.getTime() + 16 * MIN);
  const a = beginTrial(adb, 'k', 'chapter', 1000, BIG, t0);
  const b = beginTrial(adb, 'k', 'chapter', 800, BIG, t1);
  finishTrial(adb, 'k', 'chapter', a, { text: true, tokens: 300 }, new Date(t1.getTime() + MIN));
  const row = adb.query("SELECT reserved, run_token, live_since, used_at FROM trial_use WHERE trial_key = 'k' AND kind = 'chapter'").get() as {
    reserved: number;
    run_token: string;
    live_since: string;
    used_at: string | null;
  };
  expect(row.reserved).toBe(800);
  expect(row.run_token).toBe(b);
  expect(row.live_since).toBe(t1.toISOString());
  expect(row.used_at).not.toBeNull();
  expect(trialToday(adb, t1).tokens).toBe(800 + 300);
  finishTrial(adb, 'k', 'chapter', b, { text: false, tokens: 50 }, new Date(t1.getTime() + 2 * MIN));
  expect(trialToday(adb, t1).tokens).toBe(300 + 50);
  expect(trialState(adb, 'k', new Date(t1.getTime() + 3 * MIN)).chapter).toBe('used');
  const r = refusal(() => beginTrial(adb, 'k', 'chapter', 100, BIG, new Date(t1.getTime() + 3 * MIN)));
  expect(r.message).toBe('That was the free chapter. Add your own key to write more.');
});

test('a start gives back the runs the last stop cut off: no attempt counted, the reserve credited, the kind left at once', () => {
  const adb = openAccounts(':memory:');
  const now = new Date('2026-12-17T10:00:00Z');
  // a finished run with no text keeps its attempt; a used kind stays used
  const done = beginTrial(adb, 'k', 'brainstorm', 100, BIG, now);
  finishTrial(adb, 'k', 'brainstorm', done, { text: false, tokens: 40 }, now);
  const used = beginTrial(adb, 'other', 'chapter', 100, BIG, now);
  finishTrial(adb, 'other', 'chapter', used, { text: true, tokens: 60 }, now);
  // two runs in flight when the process stops
  beginTrial(adb, 'k', 'brainstorm', 100, BIG, now);
  beginTrial(adb, 'k', 'chapter', 500, BIG, now);
  expect(trialToday(adb, now).tokens).toBe(700);
  expect(releaseTrialRuns(adb)).toBe(2);
  expect(trialState(adb, 'k', now)).toEqual({ brainstorm: 'left', chapter: 'left', check: 'left' });
  expect(trialState(adb, 'other', now).chapter).toBe('used');
  expect(attempts(adb, 'k', 'brainstorm')).toBe(1);
  expect(attempts(adb, 'k', 'chapter')).toBe(0);
  expect(trialToday(adb, now).tokens).toBe(100);
  // nothing left to give back, and the kind runs again without the 15-minute wait
  expect(releaseTrialRuns(adb)).toBe(0);
  beginTrial(adb, 'k', 'chapter', 500, BIG, now);
  expect(attempts(adb, 'k', 'chapter')).toBe(1);
  expect(trialToday(adb, now).tokens).toBe(600);
});

test('config: the editor check has its own output cap (default 2000) and model (default the trial model)', () => {
  const t = loadConfig({ ...HOSTED, ...TRIAL_ENV, OPENQUIRE_TRIAL_CHECK_TOKENS: '1200', OPENQUIRE_TRIAL_EDITOR_MODEL: ' tiny-editor ' }).hosted?.trial;
  expect(t?.checkTokens).toBe(1200);
  expect(t?.editorModel).toBe('tiny-editor');
  expect(t?.model).toBe('tiny');
  const blank = loadConfig({ ...HOSTED, ...TRIAL_ENV, OPENQUIRE_TRIAL_EDITOR_MODEL: '  ', OPENQUIRE_TRIAL_CHECK_TOKENS: '' }).hosted?.trial;
  expect(blank?.editorModel).toBe('tiny');
  expect(blank?.checkTokens).toBe(2000);
  for (const bad of ['0', '-5', '1.5', 'many']) {
    expect(() => loadConfig({ ...HOSTED, ...TRIAL_ENV, OPENQUIRE_TRIAL_CHECK_TOKENS: bad })).toThrow(`OPENQUIRE_TRIAL_CHECK_TOKENS must be a positive whole number (got "${bad}")`);
  }
  const p = trialPolicyFor(openAccounts(':memory:'), loadConfig({ ...HOSTED, ...TRIAL_ENV, OPENQUIRE_TRIAL_EDITOR_MODEL: 'tiny-editor' }).hosted!.trial, 'a@example.org');
  expect(p.editorModel).toBe('tiny-editor');
  expect(p.maxTokens.check).toBe(2000);
});

test('the editor check is a kind of its own: used, running and spent like the others, with its own sentence', () => {
  const adb = openAccounts(':memory:');
  const tok = beginTrial(adb, 'k', 'check', 100, BIG);
  expect(trialState(adb, 'k')).toEqual({ brainstorm: 'left', chapter: 'left', check: 'running' });
  expect(refusal(() => beginTrial(adb, 'k', 'check', 100, BIG)).message).toBe('The free trial is already writing for you. Wait for it to finish.');
  finishTrial(adb, 'k', 'check', tok, { text: true, tokens: 40 });
  expect(trialState(adb, 'k')).toEqual({ brainstorm: 'left', chapter: 'left', check: 'used' });
  const r = refusal(() => beginTrial(adb, 'k', 'check', 100, BIG));
  expect(r.message).toBe('That was the free editor check. Add your own key to check more.');
  expect(r.status).toBe(409);
  expect(r.extra?.link).toEqual({ href: '/settings/connections', label: 'add a connection' });
  for (let i = 0; i < 3; i++) finishTrial(adb, 's', 'check', beginTrial(adb, 's', 'check', 10, BIG), { text: false, tokens: 0 });
  expect(trialState(adb, 's').check).toBe('spent');
  expect(refusal(() => beginTrial(adb, 's', 'check', 10, BIG)).message).toBe('The free trial did not get an answer in 3 tries. Add your own key to go on.');
  // the day's budget holds for it too, without an attempt
  expect(refusal(() => beginTrial(adb, 'b', 'check', 600, 5)).status).toBe(429);
  expect(attempts(adb, 'b', 'check')).toBe(0);
});

test('a start gives back an editor check the last stop cut off', () => {
  const adb = openAccounts(':memory:');
  const now = new Date('2026-12-20T10:00:00Z');
  beginTrial(adb, 'k', 'check', 300, BIG, now);
  expect(releaseTrialRuns(adb)).toBe(1);
  expect(trialState(adb, 'k', now).check).toBe('left');
  expect(attempts(adb, 'k', 'check')).toBe(0);
  expect(trialToday(adb, now).tokens).toBe(0);
});

test('accounts migration 4 widens trial_use to the check kind and keeps its rows', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'oq-acc-v3-')), 'accounts.db');
  const old = new Database(path, { create: true });
  // the trial tables as migrations 1 to 3 left them, with a row of each old kind
  old.exec(`CREATE TABLE trial_use (trial_key TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('brainstorm', 'chapter')), attempts INTEGER NOT NULL DEFAULT 0,
    live_since TEXT, reserved INTEGER NOT NULL DEFAULT 0, reserved_day TEXT, run_token TEXT, used_at TEXT, PRIMARY KEY (trial_key, kind))`);
  old.exec('CREATE TABLE trial_days (day TEXT PRIMARY KEY, tokens INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0)');
  old.exec("INSERT INTO trial_use (trial_key, kind, attempts, used_at) VALUES ('k', 'brainstorm', 1, '2026-12-01T00:00:00Z'), ('k', 'chapter', 2, NULL)");
  old.exec('PRAGMA user_version = 3');
  old.close();
  const adb = openAccounts(path);
  expect((adb.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(4);
  expect(trialState(adb, 'k')).toEqual({ brainstorm: 'used', chapter: 'left', check: 'left' });
  expect(attempts(adb, 'k', 'chapter')).toBe(2);
  beginTrial(adb, 'k', 'check', 10, BIG);
  expect(trialState(adb, 'k').check).toBe('running');
  expect(() => adb.query("INSERT INTO trial_use (trial_key, kind) VALUES ('k', 'picture')").run()).toThrow();
  closeAccounts(adb);
});
