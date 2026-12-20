import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { trialLeft, trialNotice } from '../src/lib/client/trial';
import type { TrialConfig } from '../src/lib/server/config';
import { connections } from '../src/lib/server/connections/repo';
import { createData } from '../src/lib/server/data';
import { LOCAL_OWNER_ID } from '../src/lib/server/db';
import { progress } from '../src/lib/server/guide/progress';
import { openAccounts } from '../src/lib/server/hosted/accounts';
import { beginTrial, finishTrial, trialFingerprint, trialPolicyFor } from '../src/lib/server/hosted/trial';
import { writerSettings } from '../src/lib/server/models/settings';
import { setTrial, trialStatus, type TrialKind, type TrialStatus } from '../src/lib/server/policy/trial';
import { testDb } from './helpers/db';

const EMAIL = 'ann@example.org';
const TRIAL: TrialConfig = { baseUrl: 'https://llm.test/v1', apiKey: 'sk-trial', model: 'tiny', editorModel: 'tiny', reasoningEffort: 'off', brainstormTokens: 1500, chapterTokens: 2500, checkTokens: 2000, inputTokens: 8000, dailyTokens: 2_000_000 };

/** A database with the trial policy of Ann attached (a null config is an unconfigured trial). */
function setup(config: TrialConfig | null = TRIAL) {
  const db = testDb();
  const adb = openAccounts(':memory:');
  setTrial(db, trialPolicyFor(adb, config, EMAIL));
  return { db, adb };
}

/** Uses a kind up for Ann: begins a call and ends it with text. */
function use(adb: Database, kind: TrialKind) {
  const token = beginTrial(adb, trialFingerprint(EMAIL), kind, 100, 2_000_000);
  finishTrial(adb, trialFingerprint(EMAIL), kind, token, { text: true, tokens: 50 });
}

/** The keys of the steps that are done. */
const done = (db: Database) =>
  progress(db, LOCAL_OWNER_ID)
    .steps.filter((s) => s.done)
    .map((s) => s.key);

test('trialStatus is null without a policy and with an unconfigured one', () => {
  expect(trialStatus(testDb())).toBeNull();
  expect(trialStatus(setup(null).db)).toBeNull();
});

test('with the trial left and no connection, connection and models are done and the trial is active', () => {
  const { db } = setup();
  expect(trialStatus(db)).toEqual({ brainstorm: 'left', chapter: 'left', check: 'left', active: true });
  const p = progress(db, LOCAL_OWNER_ID);
  expect(p.trial?.active).toBe(true);
  expect(done(db)).toEqual(['connection', 'models']);
  expect(p.onTrial).toBe(true);
});

test('without a trial the steps are as before and trial is null', () => {
  const db = testDb();
  expect(progress(db, LOCAL_OWNER_ID).trial).toBeNull();
  expect(done(db)).toEqual([]);
});

test('with a connection set as the writer, the trial is not active and the steps follow the usual rules', () => {
  const { db } = setup();
  const id = connections.save(db, { name: 'mine', baseUrl: 'http://localhost:1234/v1' });
  // a connection but no writer model: the trial is still what the writer would use, and the models step stays open
  expect(trialStatus(db)?.active).toBe(true);
  expect(done(db)).toEqual(['connection']);
  expect(progress(db, LOCAL_OWNER_ID).onTrial).toBe(false);
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: id, model: 'm' });
  expect(trialStatus(db)?.active).toBe(false);
  expect(progress(db, LOCAL_OWNER_ID).trial?.active).toBe(false);
  expect(done(db)).toEqual(['connection']);
  expect(progress(db, LOCAL_OWNER_ID).onTrial).toBe(false);
});

test('the status follows what is used', () => {
  const { db, adb } = setup();
  use(adb, 'brainstorm');
  expect(trialStatus(db)).toEqual({ brainstorm: 'used', chapter: 'left', check: 'left', active: true });
  use(adb, 'chapter');
  expect(trialStatus(db)).toEqual({ brainstorm: 'used', chapter: 'used', check: 'left', active: true });
  use(adb, 'check');
  expect(trialStatus(db)).toEqual({ brainstorm: 'used', chapter: 'used', check: 'used', active: true });
});

test('data.trial.status returns the same', async () => {
  const { db } = setup();
  expect(await createData(db, {}).trial.status()).toEqual(trialStatus(db));
  expect(await createData(testDb(), {}).trial.status()).toBeNull();
});

test('the notice says what is left', () => {
  const s = (brainstorm: TrialStatus['brainstorm'], chapter: TrialStatus['chapter'], check: TrialStatus['check'] = 'used'): TrialStatus => ({ brainstorm, chapter, check, active: true });
  expect(trialLeft(s('left', 'left', 'left'))).toBe('1 brainstorm answer, 1 chapter and 1 editor check');
  expect(trialLeft(s('left', 'left'))).toBe('1 brainstorm answer and 1 chapter');
  expect(trialLeft(s('left', 'used'))).toBe('1 brainstorm answer');
  expect(trialLeft(s('used', 'running'))).toBe('1 chapter');
  expect(trialLeft(s('used', 'left', 'running'))).toBe('1 chapter and 1 editor check');
  expect(trialLeft(s('used', 'used', 'left'))).toBe('1 editor check');
  expect(trialLeft(s('spent', 'used'))).toBeNull();
  expect(trialLeft(s('spent', 'used', 'spent'))).toBeNull();
  expect(trialNotice(s('left', 'left', 'left'))).toBe(
    'Using the free trial: 1 brainstorm answer, 1 chapter and 1 editor check. Left: 1 brainstorm answer, 1 chapter and 1 editor check.',
  );
  expect(trialNotice(s('used', 'spent'))).toBe('The free trial is used. Add a connection to keep writing.');
});

test('once every kind is used or spent, the steps follow the usual rules and the card is off the trial', () => {
  const { db, adb } = setup();
  use(adb, 'brainstorm');
  let p = progress(db, LOCAL_OWNER_ID);
  expect(done(db)).toEqual(['connection', 'models']);
  expect(p.onTrial).toBe(true);
  use(adb, 'chapter');
  p = progress(db, LOCAL_OWNER_ID);
  // the editor check is still left: the card stays on the trial
  expect(done(db)).toEqual(['connection', 'models']);
  expect(p.onTrial).toBe(true);
  use(adb, 'check');
  p = progress(db, LOCAL_OWNER_ID);
  expect(done(db)).toEqual([]);
  expect(p.onTrial).toBe(false);
  expect(p.trial).toEqual({ brainstorm: 'used', chapter: 'used', check: 'used', active: true });
});

test('a kind still running keeps the card on the trial', () => {
  const { db, adb } = setup();
  use(adb, 'brainstorm');
  beginTrial(adb, trialFingerprint(EMAIL), 'chapter', 100, 2_000_000);
  expect(progress(db, LOCAL_OWNER_ID).onTrial).toBe(true);
});

test('the writer names a connection that was deleted: the trial is active', () => {
  const { db } = setup();
  const id = connections.save(db, { name: 'gone', baseUrl: 'http://localhost:1234/v1' });
  writerSettings.update(db, writerSettings.global(db).id, { connection_id: id, model: 'm' });
  expect(trialStatus(db)?.active).toBe(false);
  connections.remove(db, id);
  expect(trialStatus(db)?.active).toBe(true);
  expect(progress(db, LOCAL_OWNER_ID).onTrial).toBe(true);
});
