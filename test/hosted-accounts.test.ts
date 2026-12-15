import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  countLinks, countNewAccounts, endAllSessions, endSession, issueLink, normaliseEmail, openAccounts, redeemLink, sessionAccount,
} from '../src/lib/server/hosted/accounts';

const MIN = 60_000;
const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms);

test('normaliseEmail', () => {
  expect(normaliseEmail('  Ann@Example.COM ')).toBe('ann@example.com');
  expect(normaliseEmail('ann@localhost')).toBeNull();
  expect(normaliseEmail('a@b@c.com')).toBeNull();
  expect(normaliseEmail('@example.com')).toBeNull();
  expect(normaliseEmail('ann@')).toBeNull();
  expect(normaliseEmail('a'.repeat(250) + '@b.com')).toBeNull();
  expect(normaliseEmail('a'.repeat(240) + '@b.com')).not.toBeNull();
});

test('a link redeems once into a new confirmed account and a working session', () => {
  const db = openAccounts(':memory:');
  const { token } = issueLink(db, 'Ann@Example.com');
  const got = redeemLink(db, token)!;
  expect(got.account.email).toBe('ann@example.com');
  expect(got.account.confirmedAt).not.toBeNull();
  expect(got.account.status).toBe('active');
  expect(got.account.id.length).toBeGreaterThan(10);
  expect(sessionAccount(db, got.session)?.id).toBe(got.account.id);
  expect(redeemLink(db, token)).toBeNull();
});

test('unknown, altered and expired links give null', () => {
  const db = openAccounts(':memory:');
  expect(redeemLink(db, 'nope')).toBeNull();
  const { token } = issueLink(db, 'a@b.co');
  const changed = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
  expect(redeemLink(db, changed)).toBeNull();
  const old = issueLink(db, 'a@b.co', ago(21 * MIN));
  expect(redeemLink(db, old.token)).toBeNull();
  expect(redeemLink(db, token)).not.toBeNull();
});

test('issuing a link does not create an account; a second link signs into the same one', () => {
  const db = openAccounts(':memory:');
  const a = issueLink(db, 'a@b.co');
  expect((db.query('SELECT COUNT(*) n FROM accounts').get() as { n: number }).n).toBe(0);
  const first = redeemLink(db, a.token)!;
  const second = redeemLink(db, issueLink(db, 'A@B.co').token)!;
  expect(second.account.id).toBe(first.account.id);
  expect(second.session).not.toBe(first.session);
});

test('sessions end singly and all at once, per account', () => {
  const db = openAccounts(':memory:');
  const a1 = redeemLink(db, issueLink(db, 'a@b.co').token)!;
  const a2 = redeemLink(db, issueLink(db, 'a@b.co').token)!;
  const b = redeemLink(db, issueLink(db, 'b@b.co').token)!;
  endSession(db, a1.session);
  expect(sessionAccount(db, a1.session)).toBeNull();
  expect(sessionAccount(db, a2.session)).not.toBeNull();
  endAllSessions(db, a1.account.id);
  expect(sessionAccount(db, a2.session)).toBeNull();
  expect(sessionAccount(db, b.session)).not.toBeNull();
  expect(sessionAccount(db, 'unknown')).toBeNull();
});

test('sessions last 30 days and renew on use', () => {
  const db = openAccounts(':memory:');
  const s = redeemLink(db, issueLink(db, 'a@b.co', ago(31 * DAY)).token, ago(31 * DAY))!;
  expect(sessionAccount(db, s.session)).toBeNull();
  const t = redeemLink(db, issueLink(db, 'c@b.co', ago(2 * DAY)).token, ago(2 * DAY))!;
  const expiry = () => (db.query('SELECT expires_at e FROM sessions WHERE account_id = ?').get(t.account.id) as { e: string }).e;
  const before = expiry();
  expect(sessionAccount(db, t.session)).not.toBeNull();
  const after = expiry();
  expect(after).not.toBe(before);
  expect(Date.parse(after) - Date.now()).toBeGreaterThan(29.9 * DAY);
});

test('a session younger than a day is not renewed', () => {
  const db = openAccounts(':memory:');
  const s = redeemLink(db, issueLink(db, 'a@b.co').token)!;
  const expiry = () => (db.query('SELECT expires_at e FROM sessions WHERE account_id = ?').get(s.account.id) as { e: string }).e;
  const before = expiry();
  expect(sessionAccount(db, s.session, new Date(Date.now() + 3 * 3_600_000))).not.toBeNull();
  expect(expiry()).toBe(before);
});

test('a new account id is 20 characters of a-z0-9 and ids differ', () => {
  const db = openAccounts(':memory:');
  const ids = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const a = redeemLink(db, issueLink(db, `u${i}@b.co`).token)!.account;
    expect(a.id).toMatch(/^[a-z0-9]{20}$/);
    ids.add(a.id);
  }
  expect(ids.size).toBe(200);
});

test('lastSeenAt is updated at most once a minute', () => {
  const db = openAccounts(':memory:');
  const s = redeemLink(db, issueLink(db, 'a@b.co').token)!;
  const t0 = new Date();
  const first = sessionAccount(db, s.session, t0)!;
  expect(first.lastSeenAt).toBe(t0.toISOString());
  const t1 = new Date(t0.getTime() + 30_000);
  expect(sessionAccount(db, s.session, t1)!.lastSeenAt).toBe(t0.toISOString());
  const t2 = new Date(t0.getTime() + 61_000);
  expect(sessionAccount(db, s.session, t2)!.lastSeenAt).toBe(t2.toISOString());
});

test('the database file holds no raw token or session', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oq-acc-'));
  const path = join(dir, 'accounts.db');
  const db = openAccounts(path);
  const { token } = issueLink(db, 'a@b.co');
  const { session } = redeemLink(db, token)!;
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const text = readdirSync(dir).map((f) => readFileSync(join(dir, f)).toString('latin1')).join('');
  expect(text).toContain('a@b.co');
  expect(text).not.toContain(token);
  expect(text).not.toContain(session);
  db.close();
});

test('the counters count by email and address group within the window', () => {
  const db = openAccounts(':memory:');
  issueLink(db, 'a@b.co', ago(2 * DAY), '1.2.3');
  issueLink(db, 'a@b.co', ago(MIN), '1.2.3');
  issueLink(db, 'c@b.co', ago(MIN), '1.2.3');
  issueLink(db, 'd@b.co', ago(MIN), '9.9.9');
  const since = ago(DAY);
  expect(countLinks(db, { email: 'a@b.co' }, since)).toBe(1);
  expect(countLinks(db, { email: 'a@b.co' }, ago(3 * DAY))).toBe(2);
  expect(countLinks(db, { addressGroup: '1.2.3' }, since)).toBe(2);
  expect(countLinks(db, { email: 'a@b.co', addressGroup: '9.9.9' }, since)).toBe(0);
  const l = issueLink(db, 'e@b.co', new Date(), '1.2.3');
  redeemLink(db, l.token, new Date(), '1.2.3');
  redeemLink(db, issueLink(db, 'e@b.co', new Date(), '1.2.3').token, new Date(), '1.2.3');
  expect(countNewAccounts(db, '1.2.3', since)).toBe(1);
  expect(countNewAccounts(db, '9.9.9', since)).toBe(0);
});

test('openAccounts is idempotent on a file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oq-acc-'));
  const path = join(dir, 'accounts.db');
  openAccounts(path).close();
  const db = openAccounts(path);
  expect((db.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(3);
});

test('the accounts database runs WAL with synchronous = NORMAL', () => {
  const db = openAccounts(join(mkdtempSync(join(tmpdir(), 'oq-acc-sync-')), 'accounts.db'));
  expect(db.query('PRAGMA synchronous').get()).toEqual({ synchronous: 1 });
  expect(db.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
  db.close();
});
