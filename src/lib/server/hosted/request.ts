import { redirect } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import type { Database } from 'bun:sqlite';
import type { HostedModeConfig } from '../config';
import type { Runtime } from '../runtime';
import { checkHosted } from '../guard';
import { LOCAL_OWNER_ID, withRuntime } from '../runtime';
import { megabytes } from '../policy/limits';
import { sessionAccount } from './accounts';
import { blogHasPosts } from './blog';
import { sessionToken, setSessionCookie } from './cookie';
import { makeThrottle, recordEvent } from './events';
import { makeRateLimiter } from './ratelimit';
import { userRuntime } from './runtimes';
import { countRequest, refreshUsage } from './usage';
import { join } from 'node:path';

/** Said (with a 429) to an account that makes too many requests in a minute. */
export const SLOW_DOWN_TEXT = 'Slow down a little. Try again in a minute.';
/** Said (with a 403) to a suspended account for anything but the account page, signing out and the download. */
export const SUSPENDED_TEXT = 'This account is suspended.';
/** Said (with a 429) to an account's sixth download within an hour. */
export const TOO_MANY_DOWNLOADS_TEXT = 'Too many downloads for now. Try again in an hour.';
/** Downloads of everything one account may make per hour. */
const DOWNLOADS_PER_HOUR = 5;
/** The health check: answered before the Host check, without a session. */
const HEALTH_PATH = '/health';
/** The download of everything. */
const DOWNLOAD_PATH = '/account/download';
/** Said (with a 503) when a user's database cannot be opened or migrated. */
export const BROKEN_TEXT = 'Your data could not be updated. We have been told and will fix it.';
const TEXT = { 'content-type': 'text/plain; charset=utf-8' };

/** What a hosted process holds: its config (known to be hosted) and the open accounts database. */
export type Hosted = { config: HostedModeConfig; accounts: Database };

/**
 * How a public path is served:
 * - `asset`: a built asset or a fixed file, for any method: no session lookup, no runtime.
 * - `file`: a public file, for GET and HEAD only (any other method falls through to the entries after it): no session
 *   lookup, no runtime.
 * - `page`: a public page: the session is looked up (its pages need to know who is signed in), but no runtime, no rate
 *   count, and a suspended account may use it too.
 */
export type PublicKind = 'asset' | 'file' | 'page';

/** One public path: an exact path, or with `prefix` every path that starts with it. */
export type PublicPath = { kind: PublicKind; path: string; prefix?: true };

/**
 * Every public path of the hosted site, in the order they are tried. Anything not here needs a session. Adding a public
 * page means adding it here; `test/hosted-paths.test.ts` checks this table against the folders under
 * `src/routes/(hosted)/`.
 */
export const PUBLIC_PATHS: readonly PublicPath[] = [
  { kind: 'asset', path: '/_app/immutable/', prefix: true },
  { kind: 'asset', path: '/_app/version.json' },
  { kind: 'asset', path: '/favicon.ico' },
  { kind: 'asset', path: '/robots.txt' },
  { kind: 'file', path: '/landing/', prefix: true },
  { kind: 'file', path: '/blog/images/', prefix: true },
  { kind: 'file', path: '/blog/feed.xml' },
  { kind: 'file', path: '/sitemap.xml' },
  { kind: 'page', path: '/signin' },
  { kind: 'page', path: '/auth/', prefix: true },
  { kind: 'page', path: '/welcome' },
  { kind: 'page', path: '/terms' },
  { kind: 'page', path: '/privacy' },
  { kind: 'page', path: '/blog' },
  { kind: 'page', path: '/blog/', prefix: true },
];

/**
 * How a request's path is served when it is public (the first entry of `PUBLIC_PATHS` that matches), or null when it
 * needs a session.
 * @param method the request's method (a `file` entry matches only GET and HEAD)
 * @param path the request's pathname (SvelteKit has already removed a data request's suffix)
 */
export function publicKind(method: string, path: string): PublicKind | null {
  const reads = method === 'GET' || method === 'HEAD';
  for (const entry of PUBLIC_PATHS) {
    if (entry.kind === 'file' && !reads) continue;
    if (entry.prefix ? path.startsWith(entry.path) : path === entry.path) return entry.kind;
  }
  return null;
}

/** The most an anonymous request's body may have: the sign-in form is tiny. */
export const ANONYMOUS_BODY_BYTES = 64 * 1024;

/**
 * Whether a signed-in request counts against the per-minute rate: page views and state-changing requests, but not an
 * autosave post. Every other GET (portraits, picture candidates, generation streams, the activity poll) is free.
 * @param method the request's method
 * @param path the request's pathname
 * @param pageView whether it is a page view
 */
function countsAgainstRate(method: string, path: string, pageView: boolean): boolean {
  if (path === DOWNLOAD_PATH) return false;
  if (pageView) return true;
  if (method === 'GET' || method === 'HEAD') return false;
  return !/^\/api\/.+\/autosave$/.test(path);
}

/**
 * Whether a suspended account may make a request: the account page (and its data), its sign-out actions and the download.
 * @param method the request's method
 * @param url the request's address (a form action is named in the query, as `?/signout`)
 */
function suspendedMayUse(method: string, url: URL): boolean {
  const path = url.pathname;
  if (method === 'GET' || method === 'HEAD') return path === '/account' || path === DOWNLOAD_PATH;
  return method === 'POST' && path === '/account' && (url.search === '?/signout' || url.search === '?/everywhere');
}

/**
 * Whether an account still exists: one deleted while its request waited is not given a runtime again.
 * @param h the hosted state
 * @param accountId the account
 */
function stillThere(h: Hosted, accountId: string): boolean {
  return h.accounts.query('SELECT 1 FROM accounts WHERE id = ?').get(accountId) !== null;
}

/**
 * Whether a request changes the account's data, so its usage is measured again afterwards: a state-changing request
 * (anything but GET/HEAD) that is not an autosave post.
 * @param method the request's method
 * @param path the request's pathname
 */
function changesData(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD') return false;
  return !/^\/api\/.+\/autosave$/.test(path);
}

/**
 * A throttle whose slot is taken only when the work behind it succeeded: `ready` says whether the interval has passed,
 * `keep` starts the interval.
 * @param ms the interval
 */
function makeSlot(ms: number): { ready: (key: string) => boolean; keep: (key: string) => void } {
  const last = new Map<string, number>();
  return {
    ready: (key) => Date.now() - (last.get(key) ?? -Infinity) >= ms,
    keep: (key) => void last.set(key, Date.now()),
  };
}

/**
 * Runs a bookkeeping write that must never break the request it records: an error is logged.
 * @param fn the write
 */
function note(fn: () => void): void {
  try {
    fn();
  } catch (e) {
    console.error(e);
  }
}

/**
 * The 503 answer for a user whose database cannot be opened: plain text, or for a real page navigation a minimal HTML page.
 * @param navigation whether the request is a GET/HEAD accepting text/html that is not a data request
 */
function brokenAnswer(navigation: boolean): Response {
  if (!navigation) return new Response(BROKEN_TEXT, { status: 503, headers: TEXT });
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>OpenQuire</title></head><body><p>${BROKEN_TEXT}</p></body></html>`;
  return new Response(html, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

/**
 * Whether a request's body is over the limit: its Content-Length says so, or, with no usable length (none, or not a whole
 * number; a chunked body), reading it from a copy of the request passes the limit (the original stays unread for the route).
 * @param request the request
 * @param max the most bytes a body may have
 */
async function bodyTooLarge(request: Request, max: number): Promise<boolean> {
  const declared = request.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared.trim())) return Number(declared) > max;
  if (request.method === 'GET' || request.method === 'HEAD' || request.body === null) return false;
  const reader = request.clone().body!.getReader();
  let seen = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return false;
    seen += value.byteLength;
    if (seen > max) {
      await reader.cancel().catch(() => {});
      return true;
    }
  }
}

/**
 * The hosted request path: `/health` (GET and HEAD only, else 405) resolves first, before the Host check, with no session,
 * runtime or rate count. Then the hosted guard (403 plain text on refusal). Built assets then resolve at once, without
 * touching the accounts database (the landing and blog pictures, the feed and the sitemap are served the same way).
 * Everywhere else the session cookie is looked up; the sign-in page, the sign-in links and the public pages (/welcome,
 * /terms, /privacy, /blog and its articles) resolve without a runtime and without counting against the rate. A suspended account may read the public pages too.
 * A suspended account keeps its session (`locals.account.suspended`) but may otherwise only use the account page, its
 * sign-out actions and the download: a page view elsewhere is sent to /account (303),
 * anything else answers 403 "This account is suspended.". The download (`/account/download`) never counts against
 * the rate; a sixth one within an hour answers 429 "Too many downloads for now. Try again in an hour.". Elsewhere,
 * without a session (or with an account deleted while the request waited for its body), a page
 * view (a GET or HEAD asking for HTML, or a page's data request) is sent to /signin with a 303 (exactly `/` to
 * /welcome) and anything else answers 401 "Sign in first."; with one, `locals.account` and `locals.ownerId` are set, a page view renews the
 * cookie, and the request resolves inside the user's runtime (so runtime() in every load, action, endpoint and stream
 * it starts returns that user's). A body over the body limit (by its Content-Length, or counted when it has no usable one)
 * answers 413 "That is too much at once (<n> MB at most)."; without a session the cap is 64 KB. An account over its
 * requests per minute (page views and state-changing requests except autosaves; never portraits, streams, the activity
 * poll or assets) answers 429 "Slow down a little. Try again in a minute."
 * @param h the hosted config and accounts database
 * @returns the SvelteKit handle
 */
export function hostedHandle(h: Hosted): Handle {
  const { origin, limits } = h.config.hosted;
  const { bodyBytes, requestsPerMinute } = limits;
  const limiter = makeRateLimiter(requestsPerMinute);
  const downloads = makeRateLimiter(DOWNLOADS_PER_HOUR, 60 * 60_000);
  const rateEvents = makeThrottle(60_000);
  const brokenEvents = makeThrottle(60 * 60_000);
  const usageRefreshes = makeSlot(60_000);
  return async ({ event, resolve }) => {
    if (event.url.pathname === HEALTH_PATH) {
      // a probe calls the container by address: no Host check, no session, no runtime, no rate count
      const m = event.request.method;
      if (m !== 'GET' && m !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: { ...TEXT, allow: 'GET, HEAD' } });
      event.locals.ownerId = LOCAL_OWNER_ID;
      event.locals.account = null;
      event.locals.blog = false;
      return resolve(event);
    }
    const refusal = checkHosted(
      {
        method: event.request.method,
        host: event.request.headers.get('host'),
        secFetchSite: event.request.headers.get('sec-fetch-site'),
        origin: event.request.headers.get('origin'),
      },
      origin,
    );
    if (refusal) return new Response(refusal, { status: 403, headers: TEXT });
    const path = event.url.pathname;
    const method = event.request.method;
    const kind = publicKind(method, path);
    event.locals.ownerId = LOCAL_OWNER_ID;
    event.locals.blog = false;
    if (kind === 'asset' || kind === 'file') {
      event.locals.account = null;
      return resolve(event);
    }
    const token = sessionToken(event.cookies);
    const found = token ? sessionAccount(h.accounts, token) : null;
    const account = found ? { id: found.id, email: found.email, suspended: found.status === 'suspended' } : null;
    event.locals.account = account;
    // the one place that asks whether the blog has a visible post: for a signed-in request (the app's top bar) and for
    // the public pages (their nav and footer); a signed-out request elsewhere is turned away below and never asks
    event.locals.blog = (account !== null || kind === 'page') && blogHasPosts(h.config);
    const cap = account ? bodyBytes : Math.min(bodyBytes, ANONYMOUS_BODY_BYTES);
    if (await bodyTooLarge(event.request, cap)) return new Response(`That is too much at once (${megabytes(cap)} MB at most).`, { status: 413, headers: TEXT });
    if (kind === 'page') return resolve(event);
    const pageView = (method === 'GET' || method === 'HEAD') && (event.isDataRequest || (event.request.headers.get('accept') ?? '').includes('text/html'));
    // an account deleted while this request waited for its body counts as signed out
    if (!account || !token || !stillThere(h, account.id)) {
      if (pageView) redirect(303, path === '/' ? '/welcome' : '/signin');
      return new Response('Sign in first.', { status: 401, headers: TEXT });
    }
    if (account.suspended && !suspendedMayUse(method, event.url)) {
      if (pageView) redirect(303, '/account');
      return new Response(SUSPENDED_TEXT, { status: 403, headers: TEXT });
    }
    if (path === DOWNLOAD_PATH && !downloads.hit(account.id)) return new Response(TOO_MANY_DOWNLOADS_TEXT, { status: 429, headers: TEXT });
    if (countsAgainstRate(method, path, pageView)) {
      if (!limiter.hit(account.id)) {
        if (rateEvents(account.id)) note(() => recordEvent(h.accounts, { kind: 'rate-limit', accountId: account.id }));
        return new Response(SLOW_DOWN_TEXT, { status: 429, headers: { ...TEXT, 'retry-after': '60' } });
      }
      note(() => countRequest(h.accounts, account.id));
    }
    if (pageView && !event.isDataRequest) setSessionCookie(event.cookies, h.config, token);
    let rt: Runtime;
    try {
      rt = userRuntime(h.config, account.id, account.email, h.accounts);
    } catch (e) {
      console.error(e);
      if (brokenEvents(account.id)) note(() => recordEvent(h.accounts, { kind: 'broken', accountId: account.id, detail: (e instanceof Error ? e.message : String(e)).slice(0, 200) }));
      return brokenAnswer(pageView && !event.isDataRequest);
    }
    const response = await withRuntime(rt, () => resolve(event));
    // an account that deleted itself in this request has nothing left to measure
    if (changesData(method, path) && usageRefreshes.ready(account.id) && stillThere(h, account.id)) {
      try {
        refreshUsage(h.accounts, account.id, rt.db, join(h.config.hosted.dataDir, 'users', account.id));
        usageRefreshes.keep(account.id);
      } catch (e) {
        console.error(e);
      }
    }
    return response;
  };
}
