import type { Database } from 'bun:sqlite';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { ModelInfo } from '../llm/client';

/**
 * Which addresses the server may fetch for one database's user. `allow` lists `host:port` pairs exempt from the rule
 * (only the test suites' mock provider); `resolve` turns a host name into every address it resolves to (A and AAAA);
 * `fetch` replaces the global fetch (only in tests, to see what is sent where).
 */
export type OutboundPolicy = { allow: string[]; resolve: (host: string) => Promise<string[]>; fetch?: typeof fetch };

/** How outboundFetch treats a 3xx answer under a policy. */
export type OutboundOptions = {
  /**
   * How many redirects to follow, each hop held to the whole rule (0, the default: a redirect is refused). Only for a
   * GET that carries no key: the caller's headers go to every hop.
   */
  redirects?: number;
};

/** The refusal of an address the rule does not allow. */
export const NOT_ALLOWED_TEXT = 'This address is not allowed here: use a public https address.';

/** A fetch the outbound rule refused before anything was sent, or a redirect it did not follow. */
export class OutboundRefused extends Error {
  /**
   * @param message the plain-words reason
   */
  constructor(message: string = NOT_ALLOWED_TEXT) {
    super(message);
    this.name = 'OutboundRefused';
  }
}

const POLICY_KEY = Symbol.for('openquire.policy.outbound');
const TESTS_KEY = Symbol.for('openquire.policy.connection-tests');
const slot = globalThis as unknown as Record<symbol, unknown>;
/** The policy per database, shared by every instance of this module (Vite can load it more than once). */
const policies = (slot[POLICY_KEY] ??= new WeakMap<Database, OutboundPolicy>()) as WeakMap<Database, OutboundPolicy>;
/** The connection limits, recent tests and list fetches, and kept model lists per database, shared the same way. */
const testLimits = (slot[TESTS_KEY] ??= new WeakMap<Database, LimitState>()) as WeakMap<Database, LimitState>;

const HOUR_MS = 60 * 60_000;

/**
 * Sets (or with null removes) the outbound policy of a database. A database without one fetches as the local app does.
 * @param db the user's database
 * @param policy the policy, or null for none
 */
export function setOutboundPolicy(db: Database, policy: OutboundPolicy | null): void {
  if (policy) policies.set(db, policy);
  else policies.delete(db);
}

/**
 * The outbound policy of a database, or null when it has none (local mode).
 * @param db the database
 */
export function outboundPolicy(db: Database): OutboundPolicy | null {
  return policies.get(db) ?? null;
}

/**
 * Every address a host name resolves to, A and AAAA, as the system resolver gives them (the same one fetch uses).
 * @param host the host name
 */
export async function resolveHost(host: string): Promise<string[]> {
  const found = await lookup(host, { all: true, verbatim: true });
  return found.map((a) => a.address);
}

/**
 * Parses an IPv4 address in dotted form into its four numbers.
 * @param ip the address
 * @returns the numbers, or null when it is not a dotted IPv4 address
 */
function ipv4Parts(ip: string): number[] | null {
  if (isIP(ip) !== 4) return null;
  return ip.split('.').map(Number);
}

/**
 * Parses an IPv6 address (with :: shortening, an IPv4 tail or a zone) into its eight 16-bit groups.
 * @param ip the address, without brackets
 * @returns the groups, or null when it is not an IPv6 address
 */
function ipv6Groups(ip: string): number[] | null {
  const bare = ip.split('%')[0]!;
  if (isIP(bare) !== 6) return null;
  let text = bare;
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail) {
    const [a, b, c, d] = ipv4Parts(tail[1]!)!;
    text = text.slice(0, -tail[1]!.length) + ((a! << 8) | b!).toString(16) + ':' + ((c! << 8) | d!).toString(16);
  }
  const halves = text.split('::');
  const part = (s: string) => (s === '' ? [] : s.split(':').map((h) => parseInt(h, 16)));
  const head = part(halves[0]!);
  if (halves.length === 1) return head;
  const rest = part(halves[1]!);
  return [...head, ...new Array(8 - head.length - rest.length).fill(0), ...rest];
}

/**
 * Whether an IPv4 address (as four numbers) is public: not in 0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12,
 * 192.0.0/24, 192.168/16, 198.18/15, nor 224/4 and above.
 * @param p the four numbers
 */
function publicV4([a, b, c]: number[]): boolean {
  if (a === 0 || a === 10 || a === 127 || a! >= 224) return false;
  if (a === 100 && b! >= 64 && b! <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b! >= 16 && b! <= 31) return false;
  if (a === 192 && b === 0 && c === 0) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  return true;
}

/**
 * Whether an IP address is public, so the server may fetch from it for a user. Not public: 0.0.0.0/8, 10/8, 100.64/10,
 * 127/8, 169.254/16, 172.16/12, 192.0.0/24, 192.168/16, 198.18/15, 224/4 and above; ::/96 (:: and ::1 among them),
 * fc00::/7, fe80::/10, ff00::/8, ::ffff:0:0/96 when the IPv4 address it maps is not public, 64:ff9b::/96,
 * 64:ff9b:1::/48, 2002::/16 (6to4) and 2001::/32 (Teredo), whose tunnels can carry an inside IPv4 address.
 * Anything that is not an IP address is not public either.
 * @param ip the address (IPv6 with or without brackets)
 */
export function isPublicAddress(ip: string): boolean {
  const v4 = ipv4Parts(ip);
  if (v4) return publicV4(v4);
  const g = ipv6Groups(ip.replace(/^\[(.*)\]$/, '$1'));
  if (!g) return false;
  const zeros = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (zeros(6)) return false; // ::/96: the unspecified address, loopback and the old IPv4-compatible forms
  if (zeros(5) && g[5] === 0xffff) return publicV4([g[6]! >> 8, g[6]! & 0xff, g[7]! >> 8, g[7]! & 0xff]);
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return false;
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return false; // 64:ff9b:1::/48, local-use NAT64
  if (g[0] === 0x2002) return false; // 6to4
  if (g[0] === 0x2001 && g[1] === 0) return false; // Teredo
  if ((g[0]! & 0xfe00) === 0xfc00) return false;
  if ((g[0]! & 0xffc0) === 0xfe80) return false;
  if ((g[0]! & 0xff00) === 0xff00) return false;
  return true;
}

/**
 * The `host:port` of a URL as the allow list names it, with the scheme's default port filled in.
 * @param url the parsed URL
 */
function hostPort(url: URL): string {
  const port = url.port || (url.protocol === 'https:' ? '443' : url.protocol === 'http:' ? '80' : '');
  return `${url.hostname.toLowerCase()}:${port}`;
}

/**
 * Parses a URL, refusing what cannot be parsed.
 * @param url the address
 * @throws OutboundRefused when it is not a URL
 */
function parse(url: string | URL): URL {
  try {
    return new URL(String(url));
  } catch {
    throw new OutboundRefused();
  }
}

/**
 * The part of the rule that needs no lookup: an allow-listed `host:port` passes; otherwise the URL must be https on port
 * 443 with no user name or password, and a host that is an IP literal must be public.
 * @param policy the outbound policy
 * @param url the address
 * @returns whether the address is on the allow list (and so exempt from the rest)
 * @throws OutboundRefused when the address is not allowed
 */
export function checkUrlShape(policy: OutboundPolicy, url: string | URL): boolean {
  const u = parse(url);
  if (policy.allow.includes(hostPort(u))) return true;
  if (u.protocol !== 'https:' || (u.port !== '' && u.port !== '443') || u.username !== '' || u.password !== '') throw new OutboundRefused();
  const host = u.hostname.replace(/^\[(.*)\]$/, '$1');
  if (isIP(host) !== 0 && !isPublicAddress(host)) throw new OutboundRefused();
  return false;
}

/**
 * The whole outbound rule: the shape (checkUrlShape), then, for a host name, every address it resolves to (A and AAAA)
 * must be public. A lookup that fails rejects with its own error.
 * @param policy the outbound policy
 * @param url the address
 * @returns the addresses the request must connect to (IPv4 first), or null when the URL's own host is used: an
 *   allow-listed address or an IP literal
 * @throws OutboundRefused when the address is not allowed, or the name resolves to no address
 */
async function checkedAddresses(policy: OutboundPolicy, url: string | URL): Promise<string[] | null> {
  if (checkUrlShape(policy, url)) return null;
  const host = parse(url).hostname.replace(/^\[(.*)\]$/, '$1');
  if (isIP(host) !== 0) return null;
  const addresses = await policy.resolve(host);
  if (addresses.length === 0 || !addresses.every(isPublicAddress)) throw new OutboundRefused();
  return [...addresses.filter((a) => isIP(a) === 4), ...addresses.filter((a) => isIP(a) !== 4)];
}

/**
 * The whole outbound rule as a check alone (see checkedAddresses): for a caller that wants the refusal without a fetch.
 * @param policy the outbound policy
 * @param url the address
 * @throws OutboundRefused when the address is not allowed, or the name resolves to no address
 */
export async function checkUrl(policy: OutboundPolicy, url: string | URL): Promise<void> {
  await checkedAddresses(policy, url);
}

/** Failures of a connection that never opened, so nothing was sent: the next checked address may be tried. */
const NOT_CONNECTED = new Set(['ECONNREFUSED', 'ConnectionRefused', 'ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL', 'FailedToOpenSocket']);

/**
 * One request under a policy, never following a redirect. A host name is checked and then connected to at the very
 * addresses that passed the check: the request goes to the IP address, with the name as the Host header and as the
 * name the certificate must carry. So a name that answers the check with a public address and the connection with an
 * inside one (DNS rebinding) gets nowhere. The checked addresses are tried in order, IPv4 first, moving on only when
 * a connection could not be opened.
 * @param policy the outbound policy
 * @param url the address
 * @param init the fetch options
 * @throws OutboundRefused when the rule refuses the address (nothing is sent)
 */
async function checkedFetch(policy: OutboundPolicy, url: string | URL, init: RequestInit | undefined): Promise<Response> {
  const send = policy.fetch ?? fetch;
  const addresses = await checkedAddresses(policy, url);
  if (addresses === null) return send(url, { ...init, redirect: 'manual' });
  const named = parse(url);
  const headers = new Headers(init?.headers);
  headers.set('Host', named.host);
  for (const [i, address] of addresses.entries()) {
    const pinned = new URL(named);
    pinned.hostname = isIP(address) === 6 ? `[${address}]` : address;
    try {
      // `tls` is Bun's: the certificate is checked against the name, not the address
      return await send(pinned, { ...init, headers, redirect: 'manual', tls: { serverName: named.hostname } } as RequestInit);
    } catch (e) {
      const code = (e as { code?: unknown })?.code;
      if (i === addresses.length - 1 || init?.signal?.aborted || typeof code !== 'string' || !NOT_CONNECTED.has(code)) throw e;
    }
  }
  throw new OutboundRefused(); // not reached: the list is never empty
}

/**
 * The one fetch for a user's outbound requests. Without a policy for the database (local mode) it is plain fetch. With
 * one, the address is checked and the request connects to the addresses that passed (checkedFetch). A 3xx answer is
 * refused, unless `options.redirects` allows that many hops: then each hop's address goes through the same check, and
 * one hop more than that is refused.
 * @param db the database the request is made for, or null for none (plain fetch)
 * @param url the address
 * @param init the fetch options (`redirect` is set to 'manual' under a policy)
 * @param options how a redirect is treated under a policy
 * @throws OutboundRefused when the rule refuses an address (nothing is sent to it) or a redirect is not followed
 */
export async function outboundFetch(db: Database | null, url: string | URL, init?: RequestInit, options: OutboundOptions = {}): Promise<Response> {
  const policy = db ? outboundPolicy(db) : null;
  if (!policy) return fetch(url, init);
  let at = parse(url);
  for (let hops = 0; ; hops++) {
    const res = await checkedFetch(policy, at, init);
    if (res.status < 300 || res.status >= 400) return res;
    await res.body?.cancel().catch(() => {});
    const location = res.headers.get('location');
    if (hops >= (options.redirects ?? 0) || location === null) {
      throw new OutboundRefused(`The server at ${at.host} redirected${hops > 0 ? ' too many times' : ''}, which is not allowed here.`);
    }
    try {
      at = new URL(location, at);
    } catch {
      throw new OutboundRefused();
    }
  }
}

/** What a hosted database's connection work is held to: explicit tests and list fetches per hour, and the list cache's age. */
export type ConnectionLimits = { testsPerHour: number; listsPerHour: number; listCacheMs: number };

type LimitState = ConnectionLimits & { tests: number[]; lists: number[]; cache: Map<number, { at: number; models: ModelInfo[] }> };

/**
 * Sets (or with null removes) a database's connection limits: how many explicit connection tests (Save and test, Test
 * again, Try a model) and how many model-list fetches it may make per hour, and how long a fetched model list is kept.
 * Without limits (local mode) nothing is counted and nothing is cached.
 * @param db the user's database
 * @param limits the limits, or null for none
 */
export function setConnectionLimits(db: Database, limits: ConnectionLimits | null): void {
  if (limits === null) testLimits.delete(db);
  else testLimits.set(db, { ...limits, tests: [], lists: [], cache: new Map() });
}

/**
 * Counts one event in an hourly window, unless the window is full.
 * @param times the times counted so far
 * @param perHour the window's limit
 * @param now the current time in ms
 * @returns the times still within the hour with now added, or null when full (nothing counted)
 */
function take(times: number[], perHour: number, now: number): number[] | null {
  const recent = times.filter((t) => now - t < HOUR_MS);
  if (recent.length >= perHour) return null;
  recent.push(now);
  return recent;
}

/**
 * Counts one explicit connection test against the database's hourly limit (kept in memory).
 * @param db the database
 * @param now the current time in ms
 * @returns false, counting nothing, when the last hour already holds the limit; true otherwise (always without limits)
 */
export function takeConnectionTest(db: Database, now: number = Date.now()): boolean {
  const s = testLimits.get(db);
  if (!s) return true;
  const next = take(s.tests, s.testsPerHour, now);
  if (!next) return false;
  s.tests = next;
  return true;
}

/**
 * Whether one more explicit connection test would be allowed now, counting nothing.
 * @param db the database
 * @param now the current time in ms
 */
export function connectionTestAllowed(db: Database, now: number = Date.now()): boolean {
  const s = testLimits.get(db);
  if (!s) return true;
  return s.tests.filter((t) => now - t < HOUR_MS).length < s.testsPerHour;
}

/**
 * Counts one model-list fetch against the database's own hourly cap for lists (separate from the test limit).
 * @param db the database
 * @param now the current time in ms
 * @returns false, counting nothing, when the cap is reached; true otherwise (always without limits)
 */
export function takeModelList(db: Database, now: number = Date.now()): boolean {
  const s = testLimits.get(db);
  if (!s) return true;
  const next = take(s.lists, s.listsPerHour, now);
  if (!next) return false;
  s.lists = next;
  return true;
}

/**
 * A connection's model list as fetched within the cache's age, or null (none, too old, or no limits: local mode).
 * @param db the database
 * @param connectionId the connection
 * @param now the current time in ms
 */
export function cachedModels(db: Database, connectionId: number, now: number = Date.now()): ModelInfo[] | null {
  const s = testLimits.get(db);
  const hit = s?.cache.get(connectionId);
  if (!s || !hit) return null;
  if (now - hit.at >= s.listCacheMs) {
    s.cache.delete(connectionId);
    return null;
  }
  return hit.models;
}

/**
 * Keeps a connection's freshly fetched model list (no-op without limits).
 * @param db the database
 * @param connectionId the connection
 * @param models the list
 * @param now the current time in ms
 */
export function cacheModels(db: Database, connectionId: number, models: ModelInfo[], now: number = Date.now()): void {
  testLimits.get(db)?.cache.set(connectionId, { at: now, models });
}

/**
 * Drops a connection's kept model list (it was saved, deleted or failed a test).
 * @param db the database
 * @param connectionId the connection
 */
export function forgetModels(db: Database, connectionId: number): void {
  testLimits.get(db)?.cache.delete(connectionId);
}
