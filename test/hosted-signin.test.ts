import { expect, spyOn, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type Config } from '../src/lib/server/config';
import { issueLink, openAccounts, redeemLink } from '../src/lib/server/hosted/accounts';
import { sendMail } from '../src/lib/server/hosted/mail';
import { finishSignIn, requestLink, TOO_MANY_NEW_ACCOUNTS } from '../src/lib/server/hosted/signin';
import { isThrowaway } from '../src/lib/server/hosted/throwaway-domains';
import { TEST_MASTER_KEY } from './helpers/master-key';
import { OPERATOR_ENV } from './helpers/operator';

const ORIGIN = 'https://openquire.test';
const INVALID = 'Enter a valid email address.';
const THROWAWAY = 'That email provider is not accepted here. Use a lasting address.';
const HUMAN = 'The check that you are a person did not pass. Try again.';
const LIMIT = 'Too many sign-in links for now. Try again in an hour.';

/** A hosted config over fresh temp data and mail directories, Turnstile on when asked; `mail` false leaves it with no way to send mail. */
function hostedConfig(turnstile = false, mail = true): Config {
  const env: Record<string, string> = {
    OPENQUIRE_MODE: 'hosted',
    OPENQUIRE_DATA: mkdtempSync(join(tmpdir(), 'oq-signin-')),
    OPENQUIRE_ORIGIN: ORIGIN,
    OPENQUIRE_MASTER_KEY: TEST_MASTER_KEY, ...OPERATOR_ENV,
  };
  env.OPENQUIRE_MAIL_DIR = mkdtempSync(join(tmpdir(), 'oq-mail-'));
  if (turnstile) Object.assign(env, { OPENQUIRE_TURNSTILE_SECRET: 'secret-x', OPENQUIRE_TURNSTILE_SITEKEY: 'site-x' });
  const config = loadConfig(env);
  // a start refuses a config with no way to send mail, so "no mail" is a config changed after the load
  return mail ? config : { ...config, hosted: { ...config.hosted!, mailDir: null } };
}

/** The mails written so far, oldest first. */
function mails(config: Config): { to: string; subject: string; text: string }[] {
  const dir = config.hosted!.mailDir!;
  return readdirSync(dir).sort().map((n) => JSON.parse(readFileSync(join(dir, n), 'utf8')));
}

/** The token of the sign-in link in a mail's text. */
function tokenIn(text: string): string {
  const m = text.match(/https:\/\/openquire\.test\/auth\/([A-Za-z0-9_-]+)/);
  if (!m) throw new Error('no link in: ' + text);
  return m[1]!;
}

/** A fetch that must never be called. */
const noFetch = (() => {
  throw new Error('fetch called');
}) as unknown as typeof fetch;

/** Request inputs with defaults. */
const input = (o: Partial<{ email: string; address: string; turnstileToken: string | null }> = {}) => ({
  email: 'mara@example.org',
  address: '203.0.113.7',
  turnstileToken: null,
  ...o,
});

test('a good request writes one mail whose link signs in once', async () => {
  const config = hostedConfig();
  const accounts = openAccounts(':memory:');
  const answer = await requestLink({ config, accounts, fetch: noFetch }, input({ email: '  Mara@Example.org ' }));
  expect(answer).toEqual({ ok: true, email: 'mara@example.org' });
  const sent = mails(config);
  expect(sent.length).toBe(1);
  expect(sent[0]!.to).toBe('mara@example.org');
  expect(sent[0]!.subject).toBe('Your OpenQuire sign-in link');
  expect(sent[0]!.text).toContain('It works once and for 20 minutes. If you did not ask for it, ignore this mail.');
  const signedIn = redeemLink(accounts, tokenIn(sent[0]!.text));
  expect(signedIn?.account.email).toBe('mara@example.org');
  expect(redeemLink(accounts, tokenIn(sent[0]!.text))).toBeNull();
});

test('the answer and the mail are the same whether or not the address has an account', async () => {
  const config = hostedConfig();
  const accounts = openAccounts(':memory:');
  redeemLink(accounts, issueLink(accounts, 'known@example.org').token);
  const known = await requestLink({ config, accounts, fetch: noFetch }, input({ email: 'known@example.org' }));
  const fresh = await requestLink({ config, accounts, fetch: noFetch }, input({ email: 'fresh@example.org' }));
  expect(known).toEqual({ ok: true, email: 'known@example.org' });
  expect(fresh).toEqual({ ok: true, email: 'fresh@example.org' });
  const [a, b] = mails(config);
  expect(a!.subject).toBe(b!.subject);
  expect(a!.text.replace(tokenIn(a!.text), 'T')).toBe(b!.text.replace(tokenIn(b!.text), 'T'));
});

test('refusals come in order: address, throwaway domain, Turnstile, limits', async () => {
  const config = hostedConfig(true);
  const accounts = openAccounts(':memory:');
  let calls = 0;
  const no = (async () => {
    calls++;
    return Response.json({ success: false });
  }) as unknown as typeof fetch;
  const deps = { config, accounts, fetch: no };
  for (const bad of ['', 'mara', 'mara@example', 'a@b@example.org', 'ma ra@example.org']) {
    expect(await requestLink(deps, input({ email: bad, turnstileToken: 't' }))).toEqual({ ok: false, error: INVALID });
  }
  expect(await requestLink(deps, input({ email: 'x@mailinator.com', turnstileToken: 't' }))).toEqual({ ok: false, error: THROWAWAY });
  expect(await requestLink(deps, input({ email: 'x@sub.mailinator.com', turnstileToken: 't' }))).toEqual({ ok: false, error: THROWAWAY });
  expect(calls).toBe(0);
  // the limits come after Turnstile: a refused check is reported even when the address is over its limit
  for (let i = 0; i < 5; i++) issueLink(accounts, 'mara@example.org');
  expect(await requestLink(deps, input({ turnstileToken: 't' }))).toEqual({ ok: false, error: HUMAN });
  expect(calls).toBe(1);
  expect(mails(config)).toEqual([]);
});

test('Turnstile: off when unconfigured, checked by POST when configured, refused without a token or on failure', async () => {
  const off = hostedConfig(false);
  expect((await requestLink({ config: off, accounts: openAccounts(':memory:'), fetch: noFetch }, input())).ok).toBe(true);

  const config = hostedConfig(true);
  const accounts = openAccounts(':memory:');
  const seen: { url: string; body: string }[] = [];
  /** A siteverify stand-in answering success for the token "good". */
  const verifier = (async (url: string, init: RequestInit) => {
    const body = String(init.body);
    seen.push({ url, body });
    return Response.json({ success: new URLSearchParams(body).get('response') === 'good' });
  }) as unknown as typeof fetch;
  const deps = { config, accounts, fetch: verifier };
  expect(await requestLink(deps, input({ turnstileToken: null }))).toEqual({ ok: false, error: HUMAN });
  expect(await requestLink(deps, input({ turnstileToken: 'bad' }))).toEqual({ ok: false, error: HUMAN });
  expect(await requestLink(deps, input({ turnstileToken: 'good' }))).toEqual({ ok: true, email: 'mara@example.org' });
  expect(seen.length).toBe(2);
  expect(seen[0]!.url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
  const sent = new URLSearchParams(seen[1]!.body);
  expect(sent.get('secret')).toBe('secret-x');
  expect(sent.get('response')).toBe('good');
  expect(sent.get('remoteip')).toBe('203.0.113.7');

  const broken = (async () => {
    throw new Error('network down');
  }) as unknown as typeof fetch;
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(await requestLink({ config, accounts, fetch: broken }, input({ turnstileToken: 'good' }))).toEqual({ ok: false, error: HUMAN });
    expect(logged).toHaveBeenCalledTimes(1);
  } finally {
    logged.mockRestore();
  }
});

test('5 links per address per hour', async () => {
  const config = hostedConfig();
  const accounts = openAccounts(':memory:');
  const t0 = new Date('2026-12-14T10:00:00Z');
  const deps = (now: Date) => ({ config, accounts, fetch: noFetch, now: () => now });
  for (let i = 0; i < 5; i++) {
    // each from another network, so only the per-address limit applies
    expect((await requestLink(deps(t0), input({ address: `198.51.${i}.1` }))).ok).toBe(true);
  }
  expect(await requestLink(deps(t0), input({ address: '192.0.2.1' }))).toEqual({ ok: false, error: LIMIT });
  expect(await requestLink(deps(t0), input({ email: 'MARA@example.org', address: '192.0.2.1' }))).toEqual({ ok: false, error: LIMIT });
  expect((await requestLink(deps(t0), input({ email: 'other@example.org', address: '192.0.2.1' }))).ok).toBe(true);
  expect((await requestLink(deps(new Date(t0.getTime() + 61 * 60_000)), input({ address: '192.0.2.1' }))).ok).toBe(true);
  expect(mails(config).length).toBe(7);
});

test('10 links per address group (/24) per hour', async () => {
  const config = hostedConfig();
  const accounts = openAccounts(':memory:');
  const t0 = new Date('2026-12-14T10:00:00Z');
  const deps = (now: Date) => ({ config, accounts, fetch: noFetch, now: () => now });
  for (let i = 0; i < 10; i++) {
    expect((await requestLink(deps(t0), input({ email: `p${i}@example.org`, address: `203.0.113.${i + 1}` }))).ok).toBe(true);
  }
  expect(await requestLink(deps(t0), input({ email: 'p10@example.org', address: '203.0.113.200' }))).toEqual({ ok: false, error: LIMIT });
  expect((await requestLink(deps(t0), input({ email: 'p10@example.org', address: '203.0.114.1' }))).ok).toBe(true);
  expect((await requestLink(deps(new Date(t0.getTime() + 61 * 60_000)), input({ email: 'p11@example.org', address: '203.0.113.9' }))).ok).toBe(true);
  // IPv6 groups by /64
  for (let i = 0; i < 10; i++) {
    expect((await requestLink(deps(t0), input({ email: `v${i}@example.org`, address: `2001:db8:1:2::${i + 1}` }))).ok).toBe(true);
  }
  expect(await requestLink(deps(t0), input({ email: 'v10@example.org', address: '2001:db8:1:2:ffff::1' }))).toEqual({ ok: false, error: LIMIT });
  expect((await requestLink(deps(t0), input({ email: 'v10@example.org', address: '2001:db8:1:3::1' }))).ok).toBe(true);
});

test('a link request is not limited by the new accounts of its network (that limit applies when a link is used)', async () => {
  const config = hostedConfig();
  const accounts = openAccounts(':memory:');
  const t0 = new Date('2026-12-14T10:00:00Z');
  fillGroup(accounts, t0);
  const deps = { config, accounts, fetch: noFetch, now: () => new Date(t0.getTime() + 2 * 60 * 60_000) };
  expect(await requestLink(deps, input({ email: 'new@example.org', address: '203.0.113.50' }))).toEqual({ ok: true, email: 'new@example.org' });
});

/** Makes 30 accounts from 203.0.113.0/24 over the 20 hours before t0. */
function fillGroup(accounts: Database, t0: Date): void {
  for (let i = 0; i < 30; i++) {
    const at = new Date(t0.getTime() - (i % 20) * 60 * 60_000);
    redeemLink(accounts, issueLink(accounts, `n${i}@example.org`, at, '203.0.113.0/24').token, at, '203.0.113.0/24');
  }
}

/** How many sign-in links are used, accounts exist and sessions are open. */
const counts = (db: Database) => ({
  used: (db.query('SELECT COUNT(*) n FROM sign_in_links WHERE used_at IS NOT NULL').get() as { n: number }).n,
  accounts: (db.query('SELECT COUNT(*) n FROM accounts').get() as { n: number }).n,
  sessions: (db.query('SELECT COUNT(*) n FROM sessions').get() as { n: number }).n,
});

test('30 new accounts per address group per day, checked when a link is used; an existing account always signs in', () => {
  const accounts = openAccounts(':memory:');
  const t0 = new Date('2026-12-14T10:00:00Z');
  const later = new Date(t0.getTime() + 2 * 60 * 60_000);
  redeemLink(accounts, issueLink(accounts, 'old@example.org', new Date(t0.getTime() - 30 * 24 * 60 * 60_000)).token, new Date(t0.getTime() - 30 * 24 * 60 * 60_000));
  fillGroup(accounts, t0);
  const deps = { accounts, now: () => later };
  // a new address from the busy network: nothing is made, and the link stays usable
  const fresh = issueLink(accounts, 'new@example.org', later).token;
  const before = counts(accounts);
  expect(finishSignIn(deps, fresh, '203.0.113.50')).toEqual({ ok: false, reason: 'new-accounts' });
  expect(counts(accounts)).toEqual(before);
  // an existing account from the same network signs in
  const old = finishSignIn(deps, issueLink(accounts, 'old@example.org', later).token, '203.0.113.51');
  expect(old.ok && old.account.email).toBe('old@example.org');
  // the same new link works from another network, or the next day
  const elsewhere = finishSignIn(deps, fresh, '198.51.100.1');
  expect(elsewhere.ok && elsewhere.account.email).toBe('new@example.org');
  const nextDay = { accounts, now: () => new Date(t0.getTime() + 25 * 60 * 60_000) };
  const another = finishSignIn(nextDay, issueLink(accounts, 'another@example.org', nextDay.now()).token, '203.0.113.52');
  expect(another.ok).toBe(true);
  expect(TOO_MANY_NEW_ACCOUNTS).toBe('Too many new accounts from your network today. Try again tomorrow.');
});

test('finishSignIn works once; an unknown or expired link is "expired"', () => {
  const accounts = openAccounts(':memory:');
  const token = issueLink(accounts, 'mara@example.org').token;
  const first = finishSignIn({ accounts }, token, '203.0.113.7');
  expect(first.ok && first.account.email).toBe('mara@example.org');
  expect(finishSignIn({ accounts }, token, '203.0.113.7')).toEqual({ ok: false, reason: 'expired' });
  expect(finishSignIn({ accounts }, 'nope', '203.0.113.7')).toEqual({ ok: false, reason: 'expired' });
  const old = issueLink(accounts, 'mara@example.org', new Date(Date.now() - 21 * 60_000)).token;
  expect(finishSignIn({ accounts }, old, '203.0.113.7')).toEqual({ ok: false, reason: 'expired' });
});

test('sendMail writes one JSON file per mail into the mail directory, and refuses without one', async () => {
  const config = hostedConfig();
  await sendMail(config, { to: 'a@example.org', subject: 'S', text: 'T' });
  await sendMail(config, { to: 'b@example.org', subject: 'S', text: 'T' });
  const names = readdirSync(config.hosted!.mailDir!);
  expect(names.length).toBe(2);
  for (const n of names) expect(n).toMatch(/^\d+-[a-z0-9]+\.json$/);
  expect(mails(config).map((m) => m.to).sort()).toEqual(['a@example.org', 'b@example.org']);
  await expect(sendMail(hostedConfig(false, false), { to: 'a@example.org', subject: 'S', text: 'T' })).rejects.toThrow('Mail is not configured');
});

test('a request when mail cannot be sent says so plainly', async () => {
  const config = hostedConfig(false, false);
  const accounts: Database = openAccounts(':memory:');
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  try {
    const answer = await requestLink({ config, accounts, fetch: noFetch }, input());
    expect(answer).toEqual({ ok: false, error: 'The sign-in mail could not be sent. Try again later.' });
    expect(String(logged.mock.calls[0]?.[0])).toContain('Mail is not configured');
  } finally {
    logged.mockRestore();
  }
});

test('a link whose mail could not be sent does not count against the limits', async () => {
  const broken = hostedConfig(false, false);
  const working = hostedConfig();
  const accounts = openAccounts(':memory:');
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  try {
    for (let i = 0; i < 6; i++) {
      expect((await requestLink({ config: broken, accounts, fetch: noFetch }, input())).ok).toBe(false);
    }
  } finally {
    logged.mockRestore();
  }
  expect((accounts.query('SELECT COUNT(*) n FROM sign_in_links').get() as { n: number }).n).toBe(0);
  expect(await requestLink({ config: working, accounts, fetch: noFetch }, input())).toEqual({ ok: true, email: 'mara@example.org' });
  expect(mails(working).length).toBe(1);
});

test('the throwaway list matches a domain and its subdomains only', () => {
  expect(isThrowaway('mailinator.com')).toBe(true);
  expect(isThrowaway('a.b.mailinator.com')).toBe(true);
  expect(isThrowaway('notmailinator.com')).toBe(false);
  expect(isThrowaway('example.org')).toBe(false);
  expect(isThrowaway('gmail.com')).toBe(false);
});
