import { afterEach, expect, test } from 'bun:test';
import { LlmError, type Conn } from '../src/lib/server/llm/client';
import { MAX_IMAGE_URL_BYTES, NoImagesError, buildImageBody, generateImage } from '../src/lib/server/pictures/images';
import { startMockOpenAI } from './helpers/mock-openai';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const WEBP = new Uint8Array([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP'), 1, 2, 3]);
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

const request = { model: 'image-model', prompt: 'A keeper of the north light.', size: '1024x1536' as const };
const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

/** A mock images endpoint and a connection to it. */
function provider(images: NonNullable<Parameters<typeof startMockOpenAI>[0]>['images']) {
  const m = startMockOpenAI({ images });
  stops.push(m.stop);
  const conn: Conn = { name: 'mock', baseUrl: m.url, apiKey: null, timeoutMs: 5000, extraHeaders: {} };
  return { conn, requests: m.requests };
}

/** A small server serving one file path, recording the headers it was asked with. */
function downloadServer(path: string, body: Uint8Array) {
  const seen: Record<string, string>[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname !== path) return new Response('not found', { status: 404 });
      seen.push(Object.fromEntries(req.headers));
      return new Response(body as unknown as BodyInit, { headers: { 'content-type': 'image/png' } });
    },
  });
  stops.push(() => server.stop(true));
  return { url: `http://127.0.0.1:${server.port}${path}`, seen };
}

test('the image body is exactly model, prompt, size and n', () => {
  expect(buildImageBody(request)).toEqual({ model: 'image-model', prompt: 'A keeper of the north light.', size: '1024x1536', n: 1 });
});

test('a base64 reply is used, and the request carries the connection headers and key', async () => {
  const { conn, requests } = provider(() => ({ status: 200, json: { data: [{ b64_json: b64(PNG) }] } }));
  const out = await generateImage({ ...conn, apiKey: 'sekret', extraHeaders: { 'X-Title': 'openquire' } }, request);
  expect(out.mime).toBe('image/png');
  expect(Array.from(out.bytes)).toEqual(Array.from(PNG));
  expect(requests[0]!.method).toBe('POST');
  expect(requests[0]!.path).toBe('/v1/images/generations');
  expect(requests[0]!.body).toEqual(buildImageBody(request));
  expect(requests[0]!.headers.authorization).toBe('Bearer sekret');
  expect(requests[0]!.headers['x-title']).toBe('openquire');
});

test('JPEG and WebP replies are recognised from their bytes', async () => {
  for (const [bytes, mime] of [
    [JPEG, 'image/jpeg'],
    [WEBP, 'image/webp'],
  ] as const) {
    const { conn } = provider(() => ({ status: 200, json: { data: [{ b64_json: b64(bytes) }] } }));
    expect((await generateImage(conn, request)).mime).toBe(mime);
  }
});

test('a URL reply is fetched without the connection headers or key and typed from its bytes', async () => {
  const file = downloadServer('/portrait.png', PNG);
  const { conn } = provider(() => ({ status: 200, json: { data: [{ url: file.url }] } }));
  const out = await generateImage({ ...conn, apiKey: 'sekret', extraHeaders: { 'X-Title': 'openquire' } }, request);
  expect(out.mime).toBe('image/png');
  expect(Array.from(out.bytes)).toEqual(Array.from(PNG));
  expect(file.seen[0]!.authorization).toBeUndefined();
  expect(file.seen[0]!['x-title']).toBeUndefined();
});

test('a 404 or 405 means the connection makes no pictures', async () => {
  for (const status of [404, 405]) {
    const { conn } = provider(() => ({ status, json: { error: { message: 'nope' } } }));
    await expect(generateImage(conn, request)).rejects.toBeInstanceOf(NoImagesError);
  }
});

test('provider errors keep their message', async () => {
  const { conn } = provider(() => ({ status: 401, json: { error: { message: 'No auth credentials found' } } }));
  const error = await generateImage(conn, request).catch((e) => e);
  expect(error).toBeInstanceOf(LlmError);
  expect(error.status).toBe(401);
  expect(error.message).toContain('No auth credentials found');
});

test('a reply with no picture, neither shape, or bytes that are not an image is refused', async () => {
  const cases = [
    { status: 200, json: { data: [] } },
    { status: 200, json: { data: [{}] } },
    { status: 200, json: { data: [{ b64_json: b64(Buffer.from('not an image')) }] } },
  ];
  for (const reply of cases) {
    const { conn } = provider(() => reply);
    await expect(generateImage(conn, request)).rejects.toBeInstanceOf(LlmError);
  }
});

test('a picture link must be http or https', async () => {
  const { conn } = provider(() => ({ status: 200, json: { data: [{ url: 'ftp://example.com/a.png' }] } }));
  await expect(generateImage(conn, request)).rejects.toThrow(/not http or https/);
});

test('a picture over 20 MB is refused', async () => {
  const huge = new Uint8Array(MAX_IMAGE_URL_BYTES + 1);
  huge.set(PNG);
  const file = downloadServer('/huge.png', huge);
  const { conn } = provider(() => ({ status: 200, json: { data: [{ url: file.url }] } }));
  await expect(generateImage(conn, request)).rejects.toThrow(/over 20 MB/);
});

test('a short chat timeout is raised to at least three minutes for pictures', async () => {
  const { conn } = provider(() => ({ status: 200, json: { data: [{ b64_json: b64(PNG) }] }, delayMs: 200 }));
  const out = await generateImage({ ...conn, timeoutMs: 50 }, request);
  expect(out.mime).toBe('image/png');
});

test('aborting the signal rejects the picture request', async () => {
  const { conn } = provider(() => ({ status: 200, json: { data: [{ b64_json: b64(PNG) }] }, delayMs: 500 }));
  const ctrl = new AbortController();
  const pending = generateImage(conn, request, ctrl.signal);
  setTimeout(() => ctrl.abort(), 20);
  const error = await pending.catch((e) => e);
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(LlmError);
});
