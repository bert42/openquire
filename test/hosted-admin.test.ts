import { afterAll, expect, setDefaultTimeout, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostedMode, loadConfig } from '../src/lib/server/config';
import { issueLink, openAccounts, redeemLink } from '../src/lib/server/hosted/accounts';
import { peek, removeAccount, rotateMasterKey, setSuspended, stats, stuck, user, users } from '../src/lib/server/hosted/admin';
import { recordEvent } from '../src/lib/server/hosted/events';
import type { Hosted } from '../src/lib/server/hosted/request';
import { dropRuntime, userRuntime } from '../src/lib/server/hosted/runtimes';
import { countRequest, countRun } from '../src/lib/server/hosted/usage';
import { characters } from '../src/lib/server/characters/repo';
import { makeCodec } from '../src/lib/server/policy/keys';
import { stories } from '../src/lib/server/stories/repo';
import { chapters } from '../src/lib/server/storyline/repo';
import { closeAccounts } from './helpers/close-accounts';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';

setDefaultTimeout(30_000);

const ROOT = join(import.meta.dir, '..');
const DAY = 86_400_000;
const NOW = new Date();
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const opened: Database[] = [];
afterAll(() => {
  for (const db of opened) closeAccounts(db);
});

/** The hosted environment of one temp data directory. */
function envFor(dataDir: string): Record<string, string> {
  return { OPENQUIRE_MODE: 'hosted', OPENQUIRE_DATA: dataDir, OPENQUIRE_ORIGIN: 'https://openquire.test', OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV };
}

type World = { h: Hosted; env: Record<string, string>; ann: string; ben: string; cara: string };

/**
 * A temp data directory with three accounts (ann 20 days old and seen an hour ago, ben 10 days old and seen 3 days ago,
 * cara a day old and seen 10 days ago, set by hand), ann's database holding two stories, chapters and a character, and
 * known usage numbers.
 */
function world(): World {
  const dataDir = mkdtempSync(join(tmpdir(), 'oq-admin-'));
  const env = envFor(dataDir);
  const config = hostedMode(loadConfig(env));
  const accounts = openAccounts(join(dataDir, 'accounts.db'));
  opened.push(accounts);
  const h = { config, accounts };
  const make = (email: string, created: Date) => redeemLink(accounts, issueLink(accounts, email, created).token, created)!.account.id;
  const ann = make('ann@example.org', ago(20 * DAY));
  const ben = make('ben@example.org', ago(10 * DAY));
  const cara = make('cara@example.org', ago(1 * DAY));
  const seen = accounts.query('UPDATE accounts SET last_seen_at = ? WHERE id = ?');
  seen.run(ago(3_600_000).toISOString(), ann);
  seen.run(ago(3 * DAY).toISOString(), ben);
  seen.run(ago(10 * DAY).toISOString(), cara);

  const rt = userRuntime(config, ann, 'ann@example.org', accounts);
  const s1 = stories.create(rt.db, 1, { title: 'The Lighthouse' });
  chapters.add(rt.db, s1, 'One two three.', 'imported');
  chapters.add(rt.db, s1, 'Four five.', 'imported');
  stories.create(rt.db, 1, { title: 'Second' });
  characters.create(rt.db, 1, { name: 'Mara' });
  userRuntime(config, ben, 'ben@example.org', accounts);
  userRuntime(config, cara, 'cara@example.org', accounts);

  const usage = accounts.query("INSERT INTO usage (account_id, stories, chapters, characters, bytes, refreshed_at) VALUES (?, ?, ?, ?, ?, ?)");
  usage.run(ann, 2, 2, 1, 3_000_000, NOW.toISOString());
  usage.run(ben, 1, 0, 5, 1_000_000, NOW.toISOString());
  usage.run(cara, 0, 0, 0, 2_000_000, NOW.toISOString());
  countRequest(accounts, ann, NOW);
  for (let i = 0; i < 3; i++) countRequest(accounts, ben, NOW);
  for (let i = 0; i < 2; i++) countRequest(accounts, cara, NOW);
  for (let i = 0; i < 2; i++) countRun(accounts, ann, NOW);
  countRun(accounts, cara, NOW);
  return { h, env, ann, ben, cara };
}

const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const audit = (h: Hosted) => h.accounts.query('SELECT action, account_id AS accountId, reason FROM audit ORDER BY id').all() as { action: string; accountId: string; reason: string | null }[];

test('stats: accounts, confirmed, suspended, active by day/week/month, the trial today and the disk', () => {
  const { h, cara } = world();
  h.accounts.query('UPDATE accounts SET confirmed_at = NULL WHERE id = ?').run(cara);
  h.accounts.query("UPDATE accounts SET status = 'suspended' WHERE id = ?").run(cara);
  h.accounts.query('INSERT INTO trial_days (day, tokens, calls) VALUES (?, 500, 2)').run(NOW.toISOString().slice(0, 10));
  const s = stats(h, NOW);
  expect(s).toMatchObject({ accounts: 3, confirmed: 2, suspended: 1, active: { day: 1, week: 2, month: 3 }, trialToday: { calls: 2, tokens: 500 } });
  expect(s.diskBytes).toBeGreaterThan(0);
});

test('users: newest first by default, --since, each --top, --broken', () => {
  const { h, ann, ben, cara } = world();
  const emails = (lines: { email: string }[]) => lines.map((l) => l.email);
  const all = users(h, {}, NOW);
  expect(emails(all)).toEqual(['cara@example.org', 'ben@example.org', 'ann@example.org']);
  expect(all[2]).toMatchObject({ id: ann, status: 'active', stories: 2, characters: 1, bytes: 3_000_000, requestsToday: 1, runsToday: 2 });
  expect(all[2]!.lastSeenAt).toBe(ago(3_600_000).toISOString());
  expect(emails(users(h, { since: ago(5 * DAY) }, NOW))).toEqual(['cara@example.org']);
  expect(emails(users(h, { top: 'size' }, NOW))).toEqual(['ann@example.org', 'cara@example.org', 'ben@example.org']);
  expect(emails(users(h, { top: 'characters' }, NOW))).toEqual(['ben@example.org', 'ann@example.org', 'cara@example.org']);
  expect(emails(users(h, { top: 'requests' }, NOW))).toEqual(['ben@example.org', 'cara@example.org', 'ann@example.org']);
  expect(emails(users(h, { top: 'runs' }, NOW))).toEqual(['ann@example.org', 'cara@example.org', 'ben@example.org']);
  recordEvent(h.accounts, { kind: 'broken', accountId: ben, detail: 'x' }, ago(2 * DAY));
  recordEvent(h.accounts, { kind: 'broken', accountId: cara, detail: 'x' }, ago(40 * DAY));
  expect(emails(users(h, { broken: true }, NOW))).toEqual(['ben@example.org']);
});

test('stuck lists an address that was sent links and has no account, not one that has an account', () => {
  const { h } = world();
  issueLink(h.accounts, 'lost@example.org', ago(2 * DAY));
  issueLink(h.accounts, 'lost@example.org', ago(DAY));
  issueLink(h.accounts, 'ann@example.org', ago(DAY));
  expect(stuck(h)).toEqual([{ email: 'lost@example.org', links: 2, lastSentAt: ago(DAY).toISOString() }]);
});

test('user: the line and the newest events; null for an unknown address', () => {
  const { h, ann } = world();
  recordEvent(h.accounts, { kind: 'limit', accountId: ann, detail: 'stories' }, ago(DAY));
  recordEvent(h.accounts, { kind: 'rate-limit', accountId: ann }, ago(1000));
  const u = user(h, ' ANN@example.org ', NOW)!;
  expect(u.line).toMatchObject({ id: ann, email: 'ann@example.org', stories: 2 });
  expect(u.events.map((e) => e.kind)).toEqual(['rate-limit', 'limit']);
  expect(user(h, 'nobody@example.org', NOW)).toBeNull();
});

test('peek lists stories with chapters and words and the characters, writes the export, audits first, and leaves the database byte-identical', () => {
  const { h, ann } = world();
  dropRuntime(h.config, ann);
  const path = join(h.config.hosted!.dataDir, 'users', ann, 'openquire.db');
  const before = sha(path);
  const out = join(mkdtempSync(join(tmpdir(), 'oq-peek-')), 'story.html');
  const seen = peek(h, 'ann@example.org', { reason: 'support ticket 7' }, NOW);
  expect(seen.stories).toEqual([
    { n: 1, title: 'The Lighthouse', chapters: 2, words: 5 },
    { n: 2, title: 'Second', chapters: 0, words: 0 },
  ]);
  expect(seen.characters).toEqual(['Mara']);
  expect(seen.wrote).toBeNull();
  const wrote = peek(h, 'ann@example.org', { story: 1, out, reason: 'support ticket 7' }, NOW);
  expect(wrote.wrote).toBe(out);
  const html = readFileSync(out, 'utf8');
  expect(html).toContain('The Lighthouse');
  expect(html).toContain('Four five.');
  expect(audit(h)).toEqual([
    { action: 'peek', accountId: ann, reason: 'support ticket 7' },
    { action: 'peek', accountId: ann, reason: 'support ticket 7' },
  ]);
  expect(JSON.stringify(audit(h))).not.toContain('ann@example.org');
  expect(sha(path)).toBe(before);
  expect(() => peek(h, 'ann@example.org', { reason: '  ' }, NOW)).toThrow();
  expect(() => peek(h, 'nobody@example.org', { reason: 'x' }, NOW)).toThrow('No account with that address.');
  expect(audit(h)).toHaveLength(2);
});

test('peek on a database at an older user_version lists it and does not migrate it', () => {
  const { h, ann } = world();
  dropRuntime(h.config, ann);
  const path = join(h.config.hosted!.dataDir, 'users', ann, 'openquire.db');
  const raw = new Database(path);
  const version = (raw.query('PRAGMA user_version').get() as { user_version: number }).user_version;
  raw.exec(`PRAGMA user_version = ${version - 1}`);
  raw.close();
  const before = sha(path);
  expect(peek(h, 'ann@example.org', { reason: 'check' }, NOW).stories.map((s) => s.title)).toEqual(['The Lighthouse', 'Second']);
  expect(sha(path)).toBe(before);
  const again = new Database(path, { readonly: true });
  expect((again.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(version - 1);
  again.close();
});

test('setSuspended flips the status, keeps the sessions and audits', () => {
  const { h, ben } = world();
  const sessions = () => (h.accounts.query('SELECT COUNT(*) n FROM sessions WHERE account_id = ?').get(ben) as { n: number }).n;
  const status = () => (h.accounts.query('SELECT status FROM accounts WHERE id = ?').get(ben) as { status: string }).status;
  setSuspended(h, 'ben@example.org', true, 'spam', NOW);
  expect(status()).toBe('suspended');
  expect(sessions()).toBe(1);
  setSuspended(h, 'ben@example.org', false, 'cleared', NOW);
  expect(status()).toBe('active');
  expect(audit(h)).toEqual([
    { action: 'suspend', accountId: ben, reason: 'spam' },
    { action: 'unsuspend', accountId: ben, reason: 'cleared' },
  ]);
  expect(() => setSuspended(h, 'nobody@example.org', true, 'x', NOW)).toThrow('No account with that address.');
});

test('removeAccount removes the directory and the rows', () => {
  const { h, cara } = world();
  removeAccount(h, 'cara@example.org', 'asked by mail', NOW);
  expect(existsSync(join(h.config.hosted!.dataDir, 'users', cara))).toBe(false);
  expect(h.accounts.query('SELECT 1 FROM accounts WHERE id = ?').get(cara)).toBeNull();
  expect(audit(h)).toEqual([{ action: 'delete', accountId: cara, reason: 'asked by mail' }]);
});

test('rotateMasterKey re-seals every key under the new one; again reports them alreadyNew; a third-key value is unreadable and left; a plain value is left', () => {
  const { h, ann, ben, cara } = world();
  const oldKey = h.config.hosted!.masterKey;
  const newKey = new Uint8Array(32).fill(9);
  const thirdKey = new Uint8Array(32).fill(3);
  let made = 0;
  const put = (id: string, value: string) => {
    const db = userRuntime(h.config, id, 'x@example.org', h.accounts).db;
    db.query("INSERT INTO connections (name, base_url, api_key) VALUES (?, 'https://api.example.org/v1', ?)").run(`C${++made}`, value);
  };
  put(ann, makeCodec(oldKey, ann).seal('sk-ann'));
  put(ben, makeCodec(oldKey, ben).seal('sk-ben'));
  const third = makeCodec(thirdKey, cara).seal('sk-cara');
  put(cara, third);
  put(cara, 'plain-key');
  for (const id of [ann, ben, cara]) dropRuntime(h.config, id);
  const keys = (id: string) => {
    const db = new Database(join(h.config.hosted!.dataDir, 'users', id, 'openquire.db'), { readonly: true });
    const rows = db.query('SELECT id, api_key AS key FROM connections ORDER BY id').all() as { id: number; key: string }[];
    db.close();
    return rows;
  };

  const first = rotateMasterKey(h, newKey, NOW);
  expect(first).toMatchObject({ users: 3, rewritten: 2, alreadyNew: 0 });
  expect(first.unreadable).toEqual([{ userId: cara, connectionId: keys(cara)[0]!.id }]);
  expect(makeCodec(newKey, ann).open(keys(ann)[0]!.key)).toBe('sk-ann');
  expect(makeCodec(newKey, ben).open(keys(ben)[0]!.key)).toBe('sk-ben');
  expect(() => makeCodec(oldKey, ann).open(keys(ann)[0]!.key)).toThrow();
  expect(keys(cara).map((r) => r.key)).toEqual([third, 'plain-key']);

  const second = rotateMasterKey(h, newKey, NOW);
  expect(second).toMatchObject({ users: 3, rewritten: 0, alreadyNew: 2 });
  expect(second.unreadable).toHaveLength(1);
  const rows = audit(h);
  expect(rows.map((r) => [r.action, r.accountId])).toEqual([['rotate-master-key', '*'], ['rotate-master-key', '*']]);
  expect(rows[0]!.reason).toContain('rewritten 2');
});

/** Runs the admin script with an environment; returns its exit code and output. */
async function run(args: string[], env: Record<string, string>): Promise<{ code: number; out: string }> {
  const p = Bun.spawn(['bun', 'scripts/admin.ts', ...args], { cwd: ROOT, env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env }, stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out: out + err };
}

test('the script: stats, the usage, a missing reason, delete without --yes, local mode', async () => {
  const { env, cara, h } = world();
  const s = await run(['stats'], env);
  expect(s.code).toBe(0);
  expect(s.out).toMatch(/^accounts\s+3\b/m);
  expect(s.out).not.toContain('orphan');
  const none = await run([], env);
  expect(none.code).toBe(2);
  expect(none.out).toContain('Usage: bun run admin <command>');
  const unknown = await run(['frobnicate'], env);
  expect(unknown.code).toBe(2);
  const noReason = await run(['peek', 'ann@example.org'], env);
  expect(noReason.code).toBe(2);
  expect(noReason.out).toContain('Give a reason: --reason "');
  const noYes = await run(['delete', 'cara@example.org', '--reason', 'test'], env);
  expect(noYes.code).toBe(2);
  expect(h.accounts.query('SELECT 1 FROM accounts WHERE id = ?').get(cara)).not.toBeNull();
  const nobody = await run(['user', 'nobody@example.org'], env);
  expect(nobody.code).toBe(1);
  expect(nobody.out).toContain('No account with that address.');
  const local = await run(['stats'], { OPENQUIRE_MODE: 'local', OPENQUIRE_DB: join(mkdtempSync(join(tmpdir(), 'oq-admin-local-')), 'x.db') });
  expect(local.code).toBe(1);
  expect(local.out).toContain('The admin tool is for hosted mode: run it with the server\'s environment (OPENQUIRE_MODE=hosted and the rest).');
});

test('the script: rotate-master-key needs --server-stopped and a 32-byte key file; unreadable values exit 1', async () => {
  const { env, h, cara } = world();
  const dir = mkdtempSync(join(tmpdir(), 'oq-admin-key-'));
  const good = join(dir, 'new.key');
  writeFileSync(good, Buffer.alloc(32, 9).toString('base64') + '\n');
  const short = join(dir, 'short.key');
  writeFileSync(short, Buffer.alloc(16, 9).toString('base64'));
  const notStopped = await run(['rotate-master-key', '--new-key-file', good], env);
  expect(notStopped.code).toBe(2);
  expect(notStopped.out).toContain('--server-stopped');
  const bad = await run(['rotate-master-key', '--new-key-file', short, '--server-stopped'], env);
  expect(bad.code).toBe(1);
  expect(bad.out).toContain('must hold the base64 of exactly 32 bytes (got 16)');
  expect(audit(h)).toEqual([]);
  const ok = await run(['rotate-master-key', '--new-key-file', good, '--server-stopped'], env);
  expect(ok.code).toBe(0);
  expect(ok.out).toContain('Now start the server with the new key.');
  const db = userRuntime(h.config, cara, 'cara@example.org', h.accounts).db;
  db.query("INSERT INTO connections (name, base_url, api_key) VALUES ('C', 'https://api.example.org/v1', ?)").run(makeCodec(new Uint8Array(32).fill(3), cara).seal('k'));
  dropRuntime(h.config, cara);
  const unreadable = await run(['rotate-master-key', '--new-key-file', good, '--server-stopped'], env);
  expect(unreadable.code).toBe(1);
});

test('stats counts user directories that have no account as orphans, and the script names them only then', async () => {
  const { h, env } = world();
  expect(stats(h, NOW).orphans).toBe(0);
  mkdirSync(join(h.config.hosted!.dataDir, 'users', 'zzzzzzzzzzzzzzzzzzzz'));
  // a deletion's leftover is not an orphan: the sweep removes it
  mkdirSync(join(h.config.hosted!.dataDir, 'users', '.deleted-zzzzzzzzzzzzzzzzzzzy-1'));
  expect(stats(h, NOW).orphans).toBe(1);
  const s = await run(['stats'], env);
  expect(s.out).toContain('orphan directories  1 (no account; remove by hand after checking)');
});

test('the script prints no control characters from user text, and the table keeps its rows', async () => {
  const { h, env, ann } = world();
  const rt = userRuntime(h.config, ann, 'ann@example.org', h.accounts);
  stories.create(rt.db, 1, { title: 'Evil\u001b[31m\nTitle\u009b' });
  dropRuntime(h.config, ann);
  const p = await run(['peek', 'ann@example.org', '--reason', 'check'], env);
  expect(p.code).toBe(0);
  expect(p.out).not.toContain('\u001b');
  expect(p.out).not.toContain('\u009b');
  expect(p.out).toContain('Evil[31mTitle');
  const table = p.out.split('\n\n')[0]!.split('\n');
  expect(table).toHaveLength(4); // the header and three stories
});

test('rotateMasterKey goes on past a user database it cannot open, lists it as failed and still audits', async () => {
  const { h, env, ann } = world();
  const bad = 'zzzzzzzzzzzzzzzzzzzz';
  mkdirSync(join(h.config.hosted!.dataDir, 'users', bad));
  writeFileSync(join(h.config.hosted!.dataDir, 'users', bad, 'openquire.db'), 'this is not a database, not at all, not even close to one');
  const db = userRuntime(h.config, ann, 'ann@example.org', h.accounts).db;
  db.query("INSERT INTO connections (name, base_url, api_key) VALUES ('C', 'https://api.example.org/v1', ?)").run(makeCodec(h.config.hosted!.masterKey, ann).seal('sk-ann'));
  dropRuntime(h.config, ann);
  const newKey = new Uint8Array(32).fill(9);
  const r = rotateMasterKey(h, newKey, NOW);
  expect(r.rewritten).toBe(1);
  expect(r.failed.map((f) => f.userId)).toEqual([bad]);
  expect(r.failed[0]!.error.length).toBeGreaterThan(0);
  const rows = audit(h);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.reason).toContain('failed 1');
  const dir = mkdtempSync(join(tmpdir(), 'oq-admin-key-'));
  writeFileSync(join(dir, 'k'), Buffer.from(newKey).toString('base64'));
  const again = await run(['rotate-master-key', '--new-key-file', join(dir, 'k'), '--server-stopped'], env);
  expect(again.code).toBe(1);
  expect(again.out).toContain(bad);
});

test('peek writes the export readable by the operator only', () => {
  const { h } = world();
  const out = join(mkdtempSync(join(tmpdir(), 'oq-peek-')), 'story.html');
  peek(h, 'ann@example.org', { story: 1, out, reason: 'check' }, NOW);
  expect(statSync(out).mode & 0o777).toBe(0o600);
});

test('peek on a database from an older schema says it cannot be listed and exits 1, changing nothing', async () => {
  const { h, env } = world();
  const old = redeemLink(h.accounts, issueLink(h.accounts, 'old@example.org').token)!.account.id;
  const dir = join(h.config.hosted!.dataDir, 'users', old);
  mkdirSync(dir);
  const raw = new Database(join(dir, 'openquire.db'));
  raw.exec("CREATE TABLE stories (id INTEGER PRIMARY KEY, title TEXT NOT NULL); INSERT INTO stories (title) VALUES ('Old'); PRAGMA user_version = 2");
  raw.close();
  const before = sha(join(dir, 'openquire.db'));
  const OLD = "This account's data is from an older version and cannot be listed until its owner signs in again.";
  expect(() => peek(h, 'old@example.org', { reason: 'check' }, NOW)).toThrow(OLD);
  const p = await run(['peek', 'old@example.org', '--reason', 'check'], env);
  expect(p.code).toBe(1);
  expect(p.out).toContain(OLD);
  expect(sha(join(dir, 'openquire.db'))).toBe(before);
});

test('the script checks its arguments before it opens anything, and never makes an accounts database', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'oq-admin-empty-'));
  const missing = join(parent, 'nowhere');
  const usage = await run(['users', '--top', 'bogus'], envFor(missing));
  expect(usage.code).toBe(2);
  expect(existsSync(missing)).toBe(false);
  const noReason = await run(['suspend', 'a@example.org'], envFor(missing));
  expect(noReason.code).toBe(2);
  expect(existsSync(missing)).toBe(false);
  const empty = join(parent, 'empty');
  mkdirSync(empty);
  const s = await run(['stats'], envFor(empty));
  expect(s.code).toBe(1);
  expect(s.out).toContain(`No accounts database at ${join(empty, 'accounts.db')}: check OPENQUIRE_DATA.`);
  expect(readdirSync(empty)).toEqual([]);
});
