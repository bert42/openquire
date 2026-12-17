import { afterEach, expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { LlmError, listModels, type Conn } from '../src/lib/server/llm/client';
import { generateImage } from '../src/lib/server/pictures/images';
import {
  NOT_ALLOWED_TEXT,
  OutboundRefused,
  checkUrl,
  checkUrlShape,
  connectionTestAllowed,
  isPublicAddress,
  outboundFetch,
  outboundPolicy,
  cacheModels,
  cachedModels,
  forgetModels,
  setConnectionLimits,
  takeModelList,
  setOutboundPolicy,
  takeConnectionTest,
  type OutboundPolicy,
} from '../src/lib/server/policy/outbound';
import { startMockOpenAI } from './helpers/mock-openai';

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

/** A policy whose resolver answers from a table and records each name it was asked for. */
function policy(table: Record<string, string[]> = {}, allow: string[] = []): OutboundPolicy & { asked: string[] } {
  const asked: string[] = [];
  return {
    allow,
    asked,
    resolve: async (host) => {
      asked.push(host);
      return table[host] ?? [];
    },
  };
}

/** Runs a check and gives the refusal's message, or 'ok'. */
async function verdict(p: OutboundPolicy, url: string): Promise<string> {
  try {
    await checkUrl(p, url);
    return 'ok';
  } catch (e) {
    expect(e).toBeInstanceOf(OutboundRefused);
    return (e as Error).message;
  }
}

/** A local server that counts its requests and answers with the given response. */
function server(answer: () => Response) {
  let hits = 0;
  const s = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch() {
      hits++;
      return answer();
    },
  });
  stops.push(() => s.stop(true));
  return { url: `http://127.0.0.1:${s.port}`, hostPort: `127.0.0.1:${s.port}`, hits: () => hits };
}

test('the sentence is the one the plan fixes', () => {
  expect(NOT_ALLOWED_TEXT).toBe('This address is not allowed here: use a public https address.');
});

test('IPv4: every range the rule names is not public, its neighbours are', () => {
  const notPublic = [
    '0.0.0.0', '0.255.255.255', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.255', '127.0.0.1', '127.1.2.3',
    '169.254.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.1', '192.0.0.255', '192.168.0.1',
    '192.168.255.255', '198.18.0.1', '198.19.255.255', '224.0.0.1', '239.255.255.255', '240.0.0.1', '255.255.255.255',
  ];
  const isPublic = ['1.1.1.1', '8.8.8.8', '9.255.255.255', '11.0.0.1', '100.63.255.255', '100.128.0.1', '126.255.255.255', '128.0.0.1', '169.253.0.1', '172.15.255.255', '172.32.0.1', '192.0.1.1', '192.167.0.1', '192.169.0.1', '198.17.255.255', '198.20.0.1', '223.255.255.255'];
  for (const ip of notPublic) expect({ ip, public: isPublicAddress(ip) }).toEqual({ ip, public: false });
  for (const ip of isPublic) expect({ ip, public: isPublicAddress(ip) }).toEqual({ ip, public: true });
});

test('IPv6: ::, ::1, fc00::/7, fe80::/10, 64:ff9b::/96 and mapped private IPv4 are not public', () => {
  const notPublic = [
    '::', '::1', '[::1]', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'febf::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '[::ffff:127.0.0.1]',
    '::ffff:10.0.0.1', '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', '64:ff9b::808:808', '64:ff9b::8.8.8.8', '0:0:0:0:0:0:0:1', 'fe80::1%en0',
  ];
  const isPublic = ['2606:4700:4700::1111', '2001:4860:4860::8888', '[2606:4700::1]', '::ffff:8.8.8.8', '::ffff:808:808', 'fec0::1', '64:ff9c::1'];
  for (const ip of notPublic) expect({ ip, public: isPublicAddress(ip) }).toEqual({ ip, public: false });
  for (const ip of isPublic) expect({ ip, public: isPublicAddress(ip) }).toEqual({ ip, public: true });
});

test('what is not an IP address is not public', () => {
  for (const s of ['', 'localhost', 'example.com', '1.2.3', '::g']) expect(isPublicAddress(s)).toBe(false);
});

test('the URL must be https on port 443 with no user name or password', async () => {
  const p = policy({ 'api.example.test': ['93.184.216.34'] });
  expect(await verdict(p, 'https://api.example.test/v1')).toBe('ok');
  expect(await verdict(p, 'https://api.example.test:443/v1')).toBe('ok');
  expect(await verdict(p, 'http://api.example.test/v1')).toBe(NOT_ALLOWED_TEXT);
  expect(await verdict(p, 'http://api.example.test:443/v1')).toBe(NOT_ALLOWED_TEXT);
  expect(await verdict(p, 'https://api.example.test:8443/v1')).toBe(NOT_ALLOWED_TEXT);
  expect(await verdict(p, 'https://api.example.test:80/v1')).toBe(NOT_ALLOWED_TEXT);
  expect(await verdict(p, 'https://user:pass@api.example.test/v1')).toBe(NOT_ALLOWED_TEXT);
  expect(await verdict(p, 'https://user@api.example.test/v1')).toBe(NOT_ALLOWED_TEXT);
  expect(await verdict(p, 'ftp://api.example.test/v1')).toBe(NOT_ALLOWED_TEXT);
  expect(await verdict(p, 'not a url')).toBe(NOT_ALLOWED_TEXT);
});

test('an IP literal host must be public, in every spelling, and is never looked up', async () => {
  const p = policy();
  for (const url of [
    'https://127.0.0.1/v1',
    'https://2130706433/v1',
    'https://0x7f.1/v1',
    'https://017700000001/v1',
    'https://[::ffff:127.0.0.1]/v1',
    'https://[::1]/v1',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.5/v1',
    'https://0.0.0.0/v1',
    'https://[fd00::1]/v1',
  ]) {
    expect({ url, verdict: await verdict(p, url) }).toEqual({ url, verdict: NOT_ALLOWED_TEXT });
  }
  expect(await verdict(p, 'https://8.8.8.8/v1')).toBe('ok');
  expect(await verdict(p, 'https://[2606:4700:4700::1111]/v1')).toBe('ok');
  expect(p.asked).toEqual([]);
});

test('a name passes only when every address it resolves to is public', async () => {
  const p = policy({
    'good.example.test': ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946'],
    'loop.example.test': ['127.0.0.1'],
    'meta.example.test': ['169.254.169.254'],
    'mixed.example.test': ['93.184.216.34', '10.0.0.1'],
    'v6loop.example.test': ['93.184.216.34', '::1'],
    'mapped.example.test': ['::ffff:192.168.1.1'],
    'nat64.example.test': ['64:ff9b::a00:1'],
  });
  expect(await verdict(p, 'https://good.example.test/v1')).toBe('ok');
  for (const host of ['loop', 'meta', 'mixed', 'v6loop', 'mapped', 'nat64', 'nowhere']) {
    expect({ host, verdict: await verdict(p, `https://${host}.example.test/v1`) }).toEqual({ host, verdict: NOT_ALLOWED_TEXT });
  }
  expect(p.asked).toContain('loop.example.test');
});

test('a lookup that fails rejects with its own error, not the refusal', async () => {
  const p: OutboundPolicy = { allow: [], resolve: async () => { throw new Error('ENOTFOUND'); } };
  await expect(checkUrl(p, 'https://gone.example.test/v1')).rejects.toThrow('ENOTFOUND');
});

test('checkUrlShape is the rule without the lookup', () => {
  const p = policy();
  expect(checkUrlShape(p, 'https://name.example.test/v1')).toBe(false);
  expect(() => checkUrlShape(p, 'https://127.0.0.1/v1')).toThrow(NOT_ALLOWED_TEXT);
  expect(() => checkUrlShape(p, 'http://name.example.test/v1')).toThrow(NOT_ALLOWED_TEXT);
  expect(p.asked).toEqual([]);
});

test('the allow list exempts exactly its host:port pairs', async () => {
  const p = policy({}, ['127.0.0.1:4398']);
  expect(await verdict(p, 'http://127.0.0.1:4398/v1')).toBe('ok');
  expect(checkUrlShape(p, 'http://127.0.0.1:4398/v1')).toBe(true);
  expect(await verdict(p, 'http://127.0.0.1:4399/v1')).toBe(NOT_ALLOWED_TEXT);
  expect(await verdict(p, 'http://127.0.0.1/v1')).toBe(NOT_ALLOWED_TEXT);
  expect(await verdict(p, 'http://localhost:4398/v1')).toBe(NOT_ALLOWED_TEXT);
});

test('the policy is kept per database and can be removed', () => {
  const a = new Database(':memory:');
  const b = new Database(':memory:');
  const p = policy();
  setOutboundPolicy(a, p);
  expect(outboundPolicy(a)).toBe(p);
  expect(outboundPolicy(b)).toBeNull();
  setOutboundPolicy(a, null);
  expect(outboundPolicy(a)).toBeNull();
});

test('without a policy outboundFetch is plain fetch: http, loopback and redirects as before', async () => {
  const target = server(() => new Response('landed'));
  const hop = server(() => new Response(null, { status: 302, headers: { location: target.url + '/x' } }));
  const db = new Database(':memory:');
  expect(await (await outboundFetch(db, hop.url)).text()).toBe('landed');
  expect(await (await outboundFetch(null, target.url)).text()).toBe('landed');
  expect(target.hits()).toBe(2);
});

test('a saved public name that now resolves to 127.0.0.1 or 169.254.169.254 is refused and nothing is sent', async () => {
  const db = new Database(':memory:');
  const spy = spyOn(globalThis, 'fetch');
  try {
    for (const ip of ['127.0.0.1', '169.254.169.254']) {
      setOutboundPolicy(db, policy({ 'api.example.test': [ip] }));
      await expect(outboundFetch(db, 'https://api.example.test/v1/models')).rejects.toThrow(NOT_ALLOWED_TEXT);
    }
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

test('a 3xx answer is refused and its target is never fetched', async () => {
  const inside = server(() => new Response('secret'));
  const hop = server(() => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } }));
  const hopToInside = server(() => new Response(null, { status: 307, headers: { location: inside.url } }));
  const db = new Database(':memory:');
  setOutboundPolicy(db, policy({}, [hop.hostPort, hopToInside.hostPort, inside.hostPort]));
  await expect(outboundFetch(db, hop.url + '/v1/models')).rejects.toThrow('redirected, which is not allowed here.');
  await expect(outboundFetch(db, hopToInside.url)).rejects.toThrow(OutboundRefused);
  expect(hop.hits()).toBe(1);
  expect(hopToInside.hits()).toBe(1);
  expect(inside.hits()).toBe(0);
});

test('an allowed address is fetched with the caller\'s options', async () => {
  let seen = '';
  const s = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      seen = `${req.method} ${req.headers.get('authorization')} ${await req.text()}`;
      return new Response('ok');
    },
  });
  stops.push(() => s.stop(true));
  const db = new Database(':memory:');
  setOutboundPolicy(db, policy({}, [`127.0.0.1:${s.port}`]));
  const res = await outboundFetch(db, `http://127.0.0.1:${s.port}/v1`, { method: 'POST', headers: { Authorization: 'Bearer k' }, body: 'hi' });
  expect(await res.text()).toBe('ok');
  expect(seen).toBe('POST Bearer k hi');
});

test('the model client: a refused address is the usual connection error with the sentence, and nothing is sent', async () => {
  const mock = startMockOpenAI({ models: [{ id: 'm' }] });
  stops.push(mock.stop);
  const db = new Database(':memory:');
  setOutboundPolicy(db, policy());
  const conn: Conn = { name: 'Mock', baseUrl: mock.url, apiKey: 'k', timeoutMs: 5000, extraHeaders: {} };
  const err = await listModels(conn, db).catch((e) => e);
  expect(err).toBeInstanceOf(LlmError);
  expect(err.message).toBe(`Mock: ${NOT_ALLOWED_TEXT}`);
  expect(mock.requests.length).toBe(0);
  // the same connection with no policy on its database (local mode) works as before
  expect((await listModels(conn, new Database(':memory:'))).map((m) => m.id)).toEqual(['m']);
  expect((await listModels(conn)).map((m) => m.id)).toEqual(['m']);
});

test('the model client: a provider answering 302 to an internal address fails', async () => {
  const hop = server(() => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:1/v1/models' } }));
  const db = new Database(':memory:');
  setOutboundPolicy(db, policy({}, [hop.hostPort]));
  const conn: Conn = { name: 'Hop', baseUrl: hop.url + '/v1', apiKey: null, timeoutMs: 5000, extraHeaders: {} };
  const err = await listModels(conn, db).catch((e) => e);
  expect(err).toBeInstanceOf(LlmError);
  expect(err.message).toBe(`Hop: The server at ${hop.hostPort} redirected, which is not allowed here.`);
});

test('a picture link follows the same rule', async () => {
  const mock = startMockOpenAI({ images: () => ({ status: 200, json: { data: [{ url: 'https://pictures.example.test/p.png' }] } }) });
  stops.push(mock.stop);
  const db = new Database(':memory:');
  const p = policy({ 'pictures.example.test': ['10.1.2.3'] }, [new URL(mock.url).host]);
  setOutboundPolicy(db, p);
  const conn: Conn = { name: 'Mock', baseUrl: mock.url, apiKey: null, timeoutMs: 5000, extraHeaders: {} };
  const err = await generateImage(conn, { model: 'img', prompt: 'a cat', size: '1024x1024' }, undefined, db).catch((e) => e);
  expect(err).toBeInstanceOf(LlmError);
  expect(err.message).toBe(`Mock: ${NOT_ALLOWED_TEXT}`);
  expect(p.asked).toEqual(['pictures.example.test']);
});

test('a name is connected to at the address that passed the check, with the name as Host and certificate name', async () => {
  const calls: { url: string; host: string | null; serverName: unknown; redirect: unknown }[] = [];
  const db = new Database(':memory:');
  const p = policy({ 'api.example.test': ['2606:4700::1', '93.184.216.34'] });
  setOutboundPolicy(db, {
    ...p,
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), host: new Headers(init?.headers).get('host'), serverName: (init as { tls?: { serverName?: string } }).tls?.serverName, redirect: init?.redirect });
      return new Response('ok');
    }) as typeof fetch,
  });
  const res = await outboundFetch(db, 'https://api.example.test/v1/models?x=1', { headers: { Authorization: 'Bearer k' } });
  expect(await res.text()).toBe('ok');
  // one lookup serves the check and the connection; IPv4 is tried first
  expect(p.asked).toEqual(['api.example.test']);
  expect(calls).toEqual([{ url: 'https://93.184.216.34/v1/models?x=1', host: 'api.example.test', serverName: 'api.example.test', redirect: 'manual' }]);
});

test('the next checked address is tried only when a connection could not be opened', async () => {
  const db = new Database(':memory:');
  const failing = (code: string) => {
    const tried: string[] = [];
    setOutboundPolicy(db, {
      ...policy({ 'api.example.test': ['93.184.216.34', '2606:4700::1'] }),
      fetch: (async (url: string | URL | Request) => {
        tried.push(new URL(String(url)).host);
        if (tried.length === 1) throw Object.assign(new Error('failed'), { code });
        return new Response('second');
      }) as typeof fetch,
    });
    return tried;
  };
  let tried = failing('ECONNREFUSED');
  expect(await (await outboundFetch(db, 'https://api.example.test/')).text()).toBe('second');
  expect(tried).toEqual(['93.184.216.34', '[2606:4700::1]']);
  // a connection that broke after it opened may have delivered the request: it is not sent again
  tried = failing('ECONNRESET');
  await expect(outboundFetch(db, 'https://api.example.test/')).rejects.toThrow('failed');
  expect(tried).toEqual(['93.184.216.34']);
});

test('redirects are followed only when asked, each hop through the rule, and no further than asked', async () => {
  const target = server(() => new Response('landed'));
  const hop = server(() => new Response(null, { status: 302, headers: { location: target.url + '/p.png' } }));
  const first = server(() => new Response(null, { status: 301, headers: { location: hop.url } }));
  const inside = server(() => new Response('secret'));
  const toInside = server(() => new Response(null, { status: 302, headers: { location: inside.url } }));
  const relative = server(() => new Response(null, { status: 302, headers: { location: '/again' } }));
  const db = new Database(':memory:');
  setOutboundPolicy(db, policy({}, [target.hostPort, hop.hostPort, first.hostPort, toInside.hostPort, relative.hostPort]));
  expect(await (await outboundFetch(db, first.url, undefined, { redirects: 2 })).text()).toBe('landed');
  expect(target.hits()).toBe(1);
  // one hop more than asked
  await expect(outboundFetch(db, first.url, undefined, { redirects: 1 })).rejects.toThrow(`The server at ${hop.hostPort} redirected too many times, which is not allowed here.`);
  expect(target.hits()).toBe(1);
  // a hop to an address the rule refuses is never fetched
  await expect(outboundFetch(db, toInside.url, undefined, { redirects: 3 })).rejects.toThrow(NOT_ALLOWED_TEXT);
  expect(inside.hits()).toBe(0);
  // a relative Location is read against the hop it came from
  await expect(outboundFetch(db, relative.url, undefined, { redirects: 3 })).rejects.toThrow('redirected too many times');
  expect(relative.hits()).toBe(4);
});

test('a picture link may redirect to its storage, but not to an inside address', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const storage = server(() => new Response(png));
  const link = server(() => new Response(null, { status: 302, headers: { location: storage.url + '/p.png' } }));
  const bad = server(() => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } }));
  let answer = link.url;
  const mock = startMockOpenAI({ images: () => ({ status: 200, json: { data: [{ url: answer }] } }) });
  stops.push(mock.stop);
  const db = new Database(':memory:');
  setOutboundPolicy(db, policy({}, [new URL(mock.url).host, link.hostPort, storage.hostPort, bad.hostPort]));
  const conn: Conn = { name: 'Mock', baseUrl: mock.url, apiKey: null, timeoutMs: 5000, extraHeaders: {} };
  const made = await generateImage(conn, { model: 'img', prompt: 'a cat', size: '1024x1024' }, undefined, db);
  expect(made.mime).toBe('image/png');
  answer = bad.url;
  const err = await generateImage(conn, { model: 'img', prompt: 'a cat', size: '1024x1024' }, undefined, db).catch((e) => e);
  expect(err).toBeInstanceOf(LlmError);
  expect(err.message).toBe(`Mock: ${NOT_ALLOWED_TEXT}`);
});

test('connection limits: explicit tests and list fetches have their own hourly windows, per database', () => {
  const db = new Database(':memory:');
  const other = new Database(':memory:');
  const t0 = 1_000_000;
  // no limits set (local mode): always allowed, nothing kept
  for (let i = 0; i < 50; i++) expect([takeConnectionTest(db, t0), takeModelList(db, t0)]).toEqual([true, true]);
  cacheModels(db, 1, [{ id: 'm', contextLength: null }], t0);
  expect(cachedModels(db, 1, t0)).toBeNull();
  setConnectionLimits(db, { testsPerHour: 3, listsPerHour: 2, listCacheMs: 1000 });
  expect(connectionTestAllowed(db, t0)).toBe(true);
  expect([takeConnectionTest(db, t0), takeConnectionTest(db, t0 + 1), takeConnectionTest(db, t0 + 2)]).toEqual([true, true, true]);
  expect(connectionTestAllowed(db, t0 + 3)).toBe(false);
  expect(takeConnectionTest(db, t0 + 3)).toBe(false);
  // lists are counted apart from tests
  expect([takeModelList(db, t0 + 3), takeModelList(db, t0 + 4), takeModelList(db, t0 + 5)]).toEqual([true, true, false]);
  expect(takeConnectionTest(other, t0 + 3)).toBe(true);
  // the first of each falls out of the hour
  expect(takeConnectionTest(db, t0 + 3_600_000)).toBe(true);
  expect(takeConnectionTest(db, t0 + 3_600_000)).toBe(false);
  expect(takeModelList(db, t0 + 3_600_003)).toBe(true);
  expect(takeModelList(db, t0 + 3_600_003)).toBe(false);
  setConnectionLimits(db, null);
  expect(takeConnectionTest(db, t0 + 3_600_000)).toBe(true);
});

test('the model-list cache: kept for its age, per connection and database, dropped on request', () => {
  const db = new Database(':memory:');
  const other = new Database(':memory:');
  setConnectionLimits(db, { testsPerHour: 10, listsPerHour: 60, listCacheMs: 600_000 });
  setConnectionLimits(other, { testsPerHour: 10, listsPerHour: 60, listCacheMs: 600_000 });
  const models = [{ id: 'm', contextLength: 8000 }];
  cacheModels(db, 1, models, 0);
  expect(cachedModels(db, 1, 599_999)).toEqual(models);
  expect(cachedModels(db, 2, 1)).toBeNull();
  expect(cachedModels(other, 1, 1)).toBeNull();
  expect(cachedModels(db, 1, 600_000)).toBeNull();
  cacheModels(db, 1, models, 0);
  forgetModels(db, 1);
  expect(cachedModels(db, 1, 1)).toBeNull();
});

test('6to4, Teredo and local-use NAT64 are not public; their neighbours are', () => {
  const notPublic = ['2002::1', '2002:7f00:1::1', '2002:ffff::1', '2001::1', '2001:0:4136:e378::1', '2001:0:ffff::1', '64:ff9b:1::1', '64:ff9b:1:ffff::1'];
  const isPublic = ['2003::1', '2001:1::1', '2001:db7::1', '2001:4860::1', '64:ff9b:2::1', '64:ff9b:0:1::1'];
  for (const ip of notPublic) expect({ ip, public: isPublicAddress(ip) }).toEqual({ ip, public: false });
  for (const ip of isPublic) expect({ ip, public: isPublicAddress(ip) }).toEqual({ ip, public: true });
});

test('a Host extra header: to a refused address nothing is sent; to an allowed one the request still goes to the URL', async () => {
  const db = new Database(':memory:');
  setOutboundPolicy(db, policy({ 'shifty.example.test': ['127.0.0.1'] }));
  const spy = spyOn(globalThis, 'fetch');
  try {
    const refused: Conn = { name: 'Shifty', baseUrl: 'https://shifty.example.test/v1', apiKey: 'k', timeoutMs: 5000, extraHeaders: { Host: '127.0.0.1' } };
    const err = await listModels(refused, db).catch((e) => e);
    expect(err.message).toBe(`Shifty: ${NOT_ALLOWED_TEXT}`);
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
  const mock = startMockOpenAI({ models: [{ id: 'm' }] });
  stops.push(mock.stop);
  const elsewhere = server(() => Response.json({ data: [{ id: 'elsewhere' }] }));
  setOutboundPolicy(db, policy({}, [new URL(mock.url).host]));
  const allowed: Conn = { name: 'Mock', baseUrl: mock.url, apiKey: null, timeoutMs: 5000, extraHeaders: { Host: elsewhere.hostPort } };
  expect((await listModels(allowed, db)).map((m) => m.id)).toEqual(['m']);
  expect(mock.requests.length).toBe(1);
  expect(elsewhere.hits()).toBe(0);
});
