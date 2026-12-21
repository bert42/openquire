import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { issueLink, openAccounts, redeemLink } from '../src/lib/server/hosted/accounts';
import { trialFingerprint, trialPolicyFor } from '../src/lib/server/hosted/trial';
import { countRequest, countRun, directoryBytes, refreshUsage, usageOf } from '../src/lib/server/hosted/usage';
import { UserError } from '../src/lib/server/errors';
import { checkCount, checkGallery, checkPicture, checkRoom, checkRuns, noteRun, setLimits, type Limits } from '../src/lib/server/policy/limits';
import { stories } from '../src/lib/server/stories/repo';
import { testDb } from './helpers/db';

const BIG = { stories: 10, chapters: 10, characters: 10, gallery: 10, pictureBytes: 1000, userBytes: 1000, runs: 2, usedBytes: () => 0 };

test('refreshUsage writes the counts (a trashed chapter is not counted) and the directory bytes; a second call replaces them', () => {
  const adb = openAccounts(':memory:');
  const id = redeemLink(adb, issueLink(adb, 'u@example.org').token)!.account.id;
  const db = testDb();
  const [a, b] = [stories.create(db, 1, { title: 'A' }), stories.create(db, 1, { title: 'B' })];
  db.exec("DELETE FROM characters");
  db.exec("INSERT INTO characters (name) VALUES ('Mara')");
  db.exec(`INSERT INTO chapters (story_id, position, title, body, origin, deleted_at) VALUES
    (${a}, 1, 'c1', 'b', 'imported', NULL), (${a}, 2, 'c2', 'b', 'imported', NULL), (${b}, 1, 'c3', 'b', 'imported', '2026-12-01')`);
  const dir = mkdtempSync(join(tmpdir(), 'oq-usage-'));
  writeFileSync(join(dir, 'f'), 'x'.repeat(1234));
  const t = new Date('2026-12-14T10:00:00Z');
  refreshUsage(adb, id, db, dir, t);
  expect(usageOf(adb, id, t).usage).toEqual({ accountId: id, stories: 2, chapters: 2, characters: 1, bytes: 1234, refreshedAt: t.toISOString() });
  expect(directoryBytes(dir)).toBe(1234);
  stories.create(db, 1, { title: 'C' });
  writeFileSync(join(dir, 'g'), 'y'.repeat(66));
  const later = new Date(t.getTime() + 1000);
  refreshUsage(adb, id, db, dir, later);
  expect(usageOf(adb, id, later).usage).toEqual({ accountId: id, stories: 3, chapters: 2, characters: 1, bytes: 1300, refreshedAt: later.toISOString() });
});

test('usageOf is empty before anything is counted', () => {
  const adb = openAccounts(':memory:');
  expect(usageOf(adb, 'nobody')).toEqual({ usage: null, today: { requests: 0, runs: 0 } });
});

test('countRequest and countRun add up per UTC day and usageOf reads today\'s', () => {
  const adb = openAccounts(':memory:');
  const id = redeemLink(adb, issueLink(adb, 'u@example.org').token)!.account.id;
  const d1 = new Date('2026-12-14T23:59:59Z');
  const d2 = new Date('2026-12-15T00:00:01Z');
  countRequest(adb, id, d1);
  countRequest(adb, id, d1);
  countRun(adb, id, d1);
  countRequest(adb, id, d2);
  countRun(adb, id, d2);
  countRun(adb, id, d2);
  expect(usageOf(adb, id, d1).today).toEqual({ requests: 2, runs: 1 });
  expect(usageOf(adb, id, d2).today).toEqual({ requests: 1, runs: 2 });
});

test('trialFingerprint is one per person, starts with sha256: and does not hold the address; trialPolicyFor writes rows under it', () => {
  expect(trialFingerprint('a.b+x@gmail.com')).toBe(trialFingerprint('ab@googlemail.com'));
  expect(trialFingerprint('a@example.org')).not.toBe(trialFingerprint('b@example.org'));
  const f = trialFingerprint('a.b+x@gmail.com');
  expect(f.startsWith('sha256:')).toBe(true);
  expect(f).toMatch(/^sha256:[0-9a-f]{64}$/);
  for (const part of ['a.b', '@', 'gmail']) expect(f).not.toContain(part);
  const adb = openAccounts(':memory:');
  const trial = { baseUrl: 'https://llm.test/v1', apiKey: 'k', model: 'm', editorModel: 'm', reasoningEffort: 'off' as const, brainstormTokens: 1, chapterTokens: 1, checkTokens: 1, inputTokens: 1, dailyTokens: 1_000_000 };
  trialPolicyFor(adb, trial, 'a.b+x@gmail.com').begin('brainstorm', 10);
  expect(adb.query('SELECT trial_key FROM trial_use').all()).toEqual([{ trial_key: f }]);
});

/** The sentence of what a call refuses with, or null. */
function refusal(fn: () => void): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof UserError) return e.message;
    throw e;
  }
}

test('each limits check calls refused with its kind before throwing, and nothing when it passes', () => {
  const db = testDb();
  const told: string[] = [];
  const limits: Limits = { ...BIG, usedBytes: () => 1000, refused: (what) => told.push(what) };
  setLimits(db, limits);
  checkCount(db, 'stories', 9);
  checkCount(db, 'chapters', 9);
  checkCount(db, 'characters', 9);
  checkGallery(db, 9);
  checkPicture(db, 1000);
  checkRuns(db, 1);
  expect(told).toEqual([]);
  expect(refusal(() => checkCount(db, 'stories', 10))).not.toBeNull();
  expect(refusal(() => checkCount(db, 'chapters', 10))).not.toBeNull();
  expect(refusal(() => checkCount(db, 'characters', 10))).not.toBeNull();
  expect(refusal(() => checkGallery(db, 10))).not.toBeNull();
  expect(refusal(() => checkPicture(db, 1001))).not.toBeNull();
  expect(refusal(() => checkRoom(db))).not.toBeNull();
  expect(refusal(() => checkRuns(db, 2))).not.toBeNull();
  expect(told).toEqual(['stories', 'chapters', 'characters', 'gallery', 'picture', 'room', 'runs']);
  setLimits(db, { ...limits, usedBytes: () => 0 });
  told.length = 0;
  checkRoom(db);
  expect(told).toEqual([]);
});

test('noteRun calls started, and is a no-op without limits or without the callback', () => {
  const db = testDb();
  noteRun(db);
  let n = 0;
  setLimits(db, { ...BIG, started: () => n++ });
  noteRun(db);
  noteRun(db);
  expect(n).toBe(2);
  setLimits(db, BIG);
  noteRun(db);
  expect(n).toBe(2);
});
