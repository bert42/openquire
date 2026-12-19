import type { Database } from 'bun:sqlite';
import { LlmError, TimeoutError, request, type Conn } from '../llm/client';
import { megabytes, pictureLimit } from '../policy/limits';
import { OutboundRefused, outboundFetch } from '../policy/outbound';
import { pictureType } from '../media/bytes';
import type { PictureSize } from './settings';

/** What a picture run sends to the images endpoint. */
export type ImageRequest = { model: string; prompt: string; size: PictureSize };

/** The shortest time a picture request is allowed, however short the connection's own chat timeout is. */
export const MIN_IMAGE_TIMEOUT_MS = 180000;

/** The largest picture this app will take from a URL, in bytes. */
export const MAX_IMAGE_URL_BYTES = 20 * 1024 * 1024;

/** How many redirects a picture link may make under the hosted outbound rule (each hop is checked like the link). */
export const PICTURE_LINK_REDIRECTS = 3;

/** What a run shows when the connection has no images endpoint. */
export const NO_IMAGES_TEXT = 'This connection answers, but it does not offer picture generation.';

/** Thrown when a connection answers the images endpoint with 404 or 405: it does not make pictures. */
export class NoImagesError extends LlmError {
  /**
   * @param connection the connection's name
   */
  constructor(connection: string) {
    super(NO_IMAGES_TEXT, connection, null, 'no-images');
    this.name = 'NoImagesError';
  }
}

/**
 * The exact JSON body sent to /images/generations; nothing asks for a URL or base64 in particular.
 * @param r the model, prompt and size
 */
export function buildImageBody(r: ImageRequest): { model: string; prompt: string; size: PictureSize; n: 1 } {
  return { model: r.model, prompt: r.prompt, size: r.size, n: 1 };
}

/** Formats a timeout length for messages (0.2, 3, 15). */
function seconds(ms: number): string {
  return String(Math.round(ms / 100) / 10);
}

/** Turns an in-body error object into an LlmError. */
function replyError(conn: Conn, err: unknown): LlmError {
  const detail = typeof err === 'string' ? err : typeof (err as { message?: unknown })?.message === 'string' ? String((err as { message: string }).message) : JSON.stringify(err);
  const code = (err as { code?: unknown })?.code;
  const status = typeof code === 'number' ? code : null;
  return new LlmError(status === null ? `${conn.name}: ${detail}` : `${conn.name} ${status}: ${detail}`, conn.name, status, detail);
}

/**
 * Reads an image from a JSON object: `b64_json`, or an http(s) `url` fetched without the connection's headers or key.
 * It never trusts a claimed type; PNG, JPEG and WebP are recognised from the bytes, and a URL answer over 20 MB is
 * refused before the bytes are kept.
 * @param conn the connection (for names and the time limit)
 * @param item one entry of the reply's `data`
 * @param limitMs the time limit for fetching a link
 * @param signal the caller's abort signal
 * @param db the database the picture is made for (its outbound policy applies to a link), or null
 * @param maxBytes the largest picture a link may give (default: 20 MB, or the database's picture limit when lower)
 */
async function imageFromItem(conn: Conn, item: unknown, limitMs: number, signal: AbortSignal | undefined, db: Database | null, maxBytes?: number): Promise<{ mime: string; bytes: Uint8Array }> {
  const entry = item as { b64_json?: unknown; url?: unknown } | null;
  if (typeof entry?.b64_json === 'string') {
    const bytes = new Uint8Array(Buffer.from(entry.b64_json, 'base64'));
    const mime = pictureType(bytes);
    if (!mime) throw new LlmError(`${conn.name}: the reply was not a PNG, JPEG or WebP image`, conn.name, null, 'not-an-image');
    return { mime, bytes };
  }
  if (typeof entry?.url === 'string') return imageFromUrl(conn, entry.url, limitMs, signal, db, maxBytes);
  throw new LlmError(`${conn.name}: the picture reply had neither an image nor a link`, conn.name, null, 'no-image');
}

/**
 * Fetches a picture link with no connection headers and no key, under the picture time limit. Under an outbound policy
 * the link may redirect up to three times (image hosts hand out links that lead to their storage).
 * @param conn the connection
 * @param link the URL from the reply
 * @param limitMs the time limit
 * @param signal the caller's abort signal
 * @param db the database the picture is made for (its outbound policy applies), or null
 * @param maxBytes the largest picture accepted (default: 20 MB, or the database's picture limit when lower)
 */
async function imageFromUrl(conn: Conn, link: string, limitMs: number, signal: AbortSignal | undefined, db: Database | null, maxBytes?: number): Promise<{ mime: string; bytes: Uint8Array }> {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new LlmError(`${conn.name}: the picture link is not a valid address`, conn.name, null, 'bad-url');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new LlmError(`${conn.name}: the picture link is not http or https`, conn.name, null, 'bad-url');
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, limitMs);
  try {
    const res = await outboundFetch(db, url, { signal: ctrl.signal }, { redirects: PICTURE_LINK_REDIRECTS });
    if (!res.ok) throw new LlmError(`${conn.name} ${res.status}: could not fetch the picture link`, conn.name, res.status, 'picture link');
    const cap = maxBytes ?? Math.min(MAX_IMAGE_URL_BYTES, db ? (pictureLimit(db) ?? MAX_IMAGE_URL_BYTES) : MAX_IMAGE_URL_BYTES);
    const tooLarge = () => new LlmError(`${conn.name}: the picture at the link is over ${megabytes(cap)} MB`, conn.name, null, 'too-large');
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > cap) throw tooLarge();
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > cap) throw tooLarge();
    const mime = pictureType(bytes);
    if (!mime) throw new LlmError(`${conn.name}: the picture at the link was not a PNG, JPEG or WebP image`, conn.name, null, 'not-an-image');
    return { mime, bytes };
  } catch (e) {
    if (e instanceof LlmError) throw e;
    if (signal?.aborted) throw e;
    if (e instanceof OutboundRefused) throw new LlmError(`${conn.name}: ${e.message}`, conn.name, null, 'outbound-refused');
    if (timedOut) throw new TimeoutError(`${conn.name}: no picture from the link within ${seconds(limitMs)}s`, conn.name);
    const cause = e instanceof Error ? e.message : String(e);
    throw new LlmError(`${conn.name}: could not fetch the picture link (${cause})`, conn.name, null, cause);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Asks the connection's images endpoint for one picture and returns its bytes and detected type. The time limit is the
 * connection's own or 180 seconds, whichever is longer.
 * @param conn the connection (its extra headers and key are sent to the images endpoint, never to a picture link)
 * @param r the model, prompt and size
 * @param signal an abort signal (Stop)
 * @param db the database the picture is made for (its outbound policy applies to both requests), or null
 * @param maxBytes the largest picture a link may give (default: 20 MB, or the database's picture limit when lower; a
 *   story picture passes 20 MB, since it is shrunk before it is kept)
 * @throws NoImagesError when the endpoint answers 404 or 405
 * @throws LlmError on any other failure
 */
export async function generateImage(conn: Conn, r: ImageRequest, signal?: AbortSignal, db: Database | null = null, maxBytes?: number): Promise<{ mime: string; bytes: Uint8Array }> {
  const limitMs = Math.max(conn.timeoutMs, MIN_IMAGE_TIMEOUT_MS);
  const limited: Conn = { ...conn, timeoutMs: limitMs };
  let out: { mime: string; bytes: Uint8Array } | null = null;
  try {
    await request(limited, '/images/generations', { method: 'POST', body: JSON.stringify(buildImageBody(r)) }, signal, async (res) => {
      const text = await res.text();
      let j: unknown;
      try {
        j = JSON.parse(text);
      } catch {
        throw new LlmError(`${conn.name}: unexpected response: ${text.slice(0, 300)}`, conn.name, null, text.slice(0, 300));
      }
      const body = j as { error?: unknown; data?: unknown };
      if (body?.error) throw replyError(conn, body.error);
      const item = Array.isArray(body?.data) ? body.data[0] : null;
      if (item === null || item === undefined) throw new LlmError(`${conn.name}: the picture reply had no picture`, conn.name, null, 'no-image');
      out = await imageFromItem(conn, item, limitMs, signal, db, maxBytes);
    }, db);
  } catch (e) {
    if (e instanceof LlmError && (e.status === 404 || e.status === 405)) throw new NoImagesError(conn.name);
    throw e;
  }
  return out!;
}
