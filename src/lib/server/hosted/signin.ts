import type { Database } from 'bun:sqlite';
import type { Config } from '../config';
import { countLinks, countNewAccounts, dropLink, issueLink, linkState, normaliseEmail, redeemLink, type Account } from './accounts';
import { addressGroup, refusalGroup } from './address';
import { makeThrottle, recordEvent } from './events';
import { sendMail } from './mail';
import { isThrowaway } from './throwaway-domains';

/** One signup-refused event per refusal group (IPv4 /24, IPv6 /48) and detail per minute, per accounts database. */
const refusalThrottles = new WeakMap<Database, (key: string) => boolean>();
/** At most this many signup-refused events per minute in the whole process, whatever their groups. */
const REFUSALS_PER_MINUTE = 60;
const CAP_KEY = Symbol.for('openquire.hosted.refusal-cap');
/** This minute's count of written signup-refused events (on globalThis: one count per process). */
const cap = ((globalThis as Record<symbol, unknown>)[CAP_KEY] ??= { minute: -1, count: 0 }) as { minute: number; count: number };

/**
 * Takes one of this minute's signup-refused events (a fixed UTC minute by the given clock).
 * @param now the time of the refusal
 * @returns false once 60 were written in this minute
 */
function underCap(now: Date): boolean {
  const minute = Math.floor(now.getTime() / 60_000);
  if (minute !== cap.minute) {
    cap.minute = minute;
    cap.count = 0;
  }
  if (cap.count >= REFUSALS_PER_MINUTE) return false;
  cap.count++;
  return true;
}

/**
 * Records a refused sign-up: one per refusal group (IPv4 /24, IPv6 /48) and detail per minute, and at most 60 a minute
 * in all. A failure to write is logged and changes nothing else.
 * @param accounts the accounts database
 * @param detail why it was refused
 * @param email the address typed
 * @param address the visitor's address
 * @param now the time
 */
function refused(accounts: Database, detail: string, email: string, address: string, now: Date = new Date()): void {
  let pass = refusalThrottles.get(accounts);
  if (!pass) refusalThrottles.set(accounts, (pass = makeThrottle(60_000)));
  if (!pass(`${address ? refusalGroup(address) : 'none'}:${detail}`)) return;
  if (!underCap(now)) return;
  note(() => recordEvent(accounts, { kind: 'signup-refused', email, address, detail }, now));
}

/**
 * Runs an event write that must never change the answer it records: an error is logged.
 * @param fn the write
 */
function note(fn: () => void): void {
  try {
    fn();
  } catch (e) {
    console.error(e);
  }
}

const HOUR_MS = 60 * 60_000;
/** Sign-in links per email address per hour. */
const LINKS_PER_EMAIL = 5;
/** Sign-in links per client address group per hour. */
const LINKS_PER_GROUP = 10;
/** New accounts per client address group per day. */
const ACCOUNTS_PER_GROUP = 30;
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const INVALID = 'Enter a valid email address.';
const THROWAWAY = 'That email provider is not accepted here. Use a lasting address.';
const NOT_HUMAN = 'The check that you are a person did not pass. Try again.';
const TOO_MANY = 'Too many sign-in links for now. Try again in an hour.';
const MAIL_FAILED = 'The sign-in mail could not be sent. Try again later.';
/** Shown on the sign-in page when a link would make one account too many for the visitor's network today. */
export const TOO_MANY_NEW_ACCOUNTS = 'Too many new accounts from your network today. Try again tomorrow.';

/** What requestLink works with: the config, the accounts database, a fetch for Turnstile and the clock. */
export type SigninDeps = { config: Config; accounts: Database; fetch?: typeof fetch; now?: () => Date };

/** The answer to a sign-in request: the address the link went to, or the refusal to show. */
export type LinkAnswer = { ok: true; email: string } | { ok: false; error: string };

/**
 * Handles the sign-in form: checks, in order, that the email is an address, that its domain is not a throwaway one,
 * the Turnstile check (when configured) and the limits (links per address and per address group per hour; new
 * accounts per group are limited when a link is used, see finishSignIn); then issues a one-time link and mails
 * `<origin>/auth/<token>` (a link whose mail could not be sent is removed again). The answer never says whether the address already has an account.
 * @param deps config, accounts database, fetch (for Turnstile's siteverify) and clock
 * @param input the typed email, the visitor's address (see clientAddress) and the Turnstile token sent with the form
 * @returns ok with the cleaned address, or the refusal in plain words
 */
export async function requestLink(
  deps: SigninDeps,
  input: { email: string; address: string; turnstileToken: string | null },
): Promise<LinkAnswer> {
  const { config, accounts } = deps;
  if (!config.hosted) throw new Error('Sign-in needs the hosted config');
  const email = normaliseEmail(input.email);
  if (!email) return { ok: false, error: INVALID };
  const now = (deps.now ?? (() => new Date()))();
  if (isThrowaway(email.slice(email.indexOf('@') + 1))) {
    refused(accounts, 'throwaway-domain', email, input.address, now);
    return { ok: false, error: THROWAWAY };
  }
  if (config.hosted.turnstile && !(await humanCheck(deps.fetch ?? fetch, config.hosted.turnstile.secret, input.turnstileToken, input.address))) {
    refused(accounts, 'turnstile', email, input.address, now);
    return { ok: false, error: NOT_HUMAN };
  }
  const group = addressGroup(input.address);
  const hourAgo = new Date(now.getTime() - HOUR_MS);
  if (
    countLinks(accounts, { email }, hourAgo) >= LINKS_PER_EMAIL ||
    countLinks(accounts, { addressGroup: group }, hourAgo) >= LINKS_PER_GROUP
  ) {
    refused(accounts, 'too-many-links', email, input.address, now);
    return { ok: false, error: TOO_MANY };
  }
  const { token } = issueLink(accounts, email, now, group);
  try {
    await sendMail(config, {
      to: email,
      subject: 'Your OpenQuire sign-in link',
      text: `Open this link to sign in to OpenQuire:\n\n${config.hosted.origin}/auth/${token}\n\nIt works once and for 20 minutes. If you did not ask for it, ignore this mail.\n`,
    });
  } catch (e) {
    // the link never went out: it must not count against the hourly limits
    dropLink(accounts, token);
    console.error(e);
    return { ok: false, error: MAIL_FAILED };
  }
  return { ok: true, email };
}

/**
 * Uses a sign-in link (the POST of the /auth/<token> page). An address that already has an account always signs in.
 * A new address makes its account only while the visitor's address group has made fewer than 30 accounts in the last
 * day; otherwise nothing is made and the link stays unused. Checked and redeemed in one transaction.
 * @param deps the accounts database and the clock
 * @param token the raw token from the link
 * @param address the visitor's address (see clientAddress)
 * @returns the account and a raw session token, or why not: 'expired' (unknown, used or expired) or 'new-accounts'
 */
export function finishSignIn(
  deps: { accounts: Database; now?: () => Date },
  token: string,
  address: string,
): { ok: true; account: Account; session: string } | { ok: false; reason: 'expired' | 'new-accounts' } {
  const { accounts } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const group = addressGroup(address);
  const answer = accounts.transaction(() => {
    const link = linkState(accounts, token, now);
    if (!link) return { ok: false as const, reason: 'expired' as const };
    if (!link.hasAccount && countNewAccounts(accounts, group, new Date(now.getTime() - 24 * HOUR_MS)) >= ACCOUNTS_PER_GROUP) {
      return { ok: false as const, reason: 'new-accounts' as const, email: link.email };
    }
    const signedIn = redeemLink(accounts, token, now, group);
    if (!signedIn) return { ok: false as const, reason: 'expired' as const };
    return { ok: true as const, ...signedIn, isNew: !link.hasAccount };
  })();
  // events are written after the transaction: a failure to write one never rolls back or changes the sign-in
  if (!answer.ok) {
    if (answer.reason === 'new-accounts') refused(accounts, 'too-many-new-accounts', answer.email, address, now);
    return { ok: false, reason: answer.reason };
  }
  if (answer.isNew) note(() => recordEvent(accounts, { kind: 'signup', accountId: answer.account.id, email: answer.account.email, address }, now));
  return { ok: true, account: answer.account, session: answer.session };
}

/**
 * Asks Cloudflare whether a Turnstile token is good (POST to siteverify). No token, an error or an unreadable answer
 * count as a failed check.
 * @param fetcher the fetch to use
 * @param secret the Turnstile secret key
 * @param token the token the form sent
 * @param address the visitor's address, passed on as remoteip
 * @returns whether the check passed
 */
async function humanCheck(fetcher: typeof fetch, secret: string, token: string | null, address: string): Promise<boolean> {
  if (!token) return false;
  try {
    const res = await fetcher(SITEVERIFY, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token, remoteip: address }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return false;
    const answer = (await res.json()) as { success?: unknown };
    return answer.success === true;
  } catch (e) {
    console.error(e);
    return false;
  }
}
