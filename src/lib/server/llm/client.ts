import type { Database } from 'bun:sqlite';
import { OutboundRefused, outboundFetch } from '../policy/outbound';
import { parseSSE } from './sse';

export type Conn = { name: string; baseUrl: string; apiKey: string | null; timeoutMs: number; extraHeaders: Record<string, string>; trusted?: true };
export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };
export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high';
export type ChatParams = { model: string; messages: ChatMessage[]; temperature: number; maxTokens: number; reasoningEffort: ReasoningEffort };
export type Usage = { promptTokens: number; completionTokens: number; reasoningTokens?: number } | null;
export type ModelInfo = { id: string; contextLength: number | null };

/** An LLM connection failure. `message` is the user-facing text naming the connection and the cause. */
export class LlmError extends Error {
  connection: string;
  status: number | null;
  detail: string;
  /**
   * @param message User-facing text.
   * @param connection Connection name.
   * @param status HTTP status, or null.
   * @param detail Raw cause detail.
   */
  constructor(message: string, connection: string, status: number | null, detail: string) {
    super(message);
    this.name = 'LlmError';
    this.connection = connection;
    this.status = status;
    this.detail = detail;
  }
}

type Json = any;

/** A request that got no answer within the connection's timeout. */
export class TimeoutError extends LlmError {
  /**
   * @param message User-facing text.
   * @param connection Connection name.
   */
  constructor(message: string, connection: string) {
    super(message, connection, null, 'timeout');
    this.name = 'TimeoutError';
  }
}

/** A request that could not reach the server at all (DNS, refused connection, dropped network). */
export class UnreachableError extends LlmError {
  /**
   * @param message User-facing text.
   * @param connection Connection name.
   * @param detail Raw cause detail.
   */
  constructor(message: string, connection: string, detail: string) {
    super(message, connection, null, detail);
    this.name = 'UnreachableError';
  }
}

/** A 2xx answer whose body is not an OpenAI-style model list. */
export class NotModelsError extends LlmError {
  /**
   * @param connection Connection name.
   * @param body The answer's text (shortened).
   */
  constructor(connection: string, body: string) {
    super(`${connection}: unexpected response: ${body}`, connection, null, 'not-models');
    this.name = 'NotModelsError';
  }
}

/** Internal: a failure while reading the response body (network-level), as opposed to a bug or a caller error. */
class ReadError extends Error {
  what: string;
  constructor(what: string, readonly original: unknown) {
    super('read failed');
    this.what = what;
  }
}

/** Internal: wraps an error thrown by the caller's callback so it passes through request() untouched. */
class CallbackError extends Error {
  constructor(readonly original: unknown) {
    super('callback failed');
  }
}

/** Reads a response body as text, tagging read failures as ReadError. */
async function readText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch (e) {
    throw new ReadError('response', e);
  }
}

/** Builds the full endpoint URL: baseUrl without trailing slash plus path. */
function endpoint(conn: Conn, path: string): string {
  return conn.baseUrl.replace(/\/+$/, '') + path;
}

/** Builds request headers: JSON, bearer only if a key exists, extra headers win. */
function buildHeaders(conn: Conn): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (conn.apiKey !== null) h.Authorization = `Bearer ${conn.apiKey}`;
  return { ...h, ...conn.extraHeaders };
}

/** Hostname (no port) of the base URL, or '' when unparseable. */
function hostnameOf(conn: Conn): string {
  try {
    return new URL(conn.baseUrl).hostname;
  } catch {
    return '';
  }
}

/** (base URL, model) pairs that answered HTTP 400 to `reasoning_effort: 'none'`; remembered for the life of the process. */
const noneRefused = new Set<string>();

/** The key a (connection, model) pair is remembered under: the base URL without trailing slashes, a newline, the model. */
function pairKey(conn: Conn, model: string): string {
  return conn.baseUrl.replace(/\/+$/, '') + '\n' + model;
}

/** Forgets every (base URL, model) pair that refused `reasoning_effort: 'none'`. For tests. */
export function resetReasoningNoneRefusals(): void {
  noneRefused.clear();
}

/**
 * Builds the exact JSON body sent to /chat/completions.
 * Reasoning "off" per host: openrouter.ai gets `reasoning: {effort: 'none'}`, api.deepseek.com `thinking: {type: 'disabled'}` (and
 * `{type: 'enabled'}` for low/medium/high), every other host `reasoning_effort: 'none'` unless that (base URL, model) pair answered 400 to it before.
 * @param conn Connection (its host decides the reasoning parameter shape).
 * @param p Chat parameters.
 * @param stream Whether to request streaming (adds stream_options.include_usage).
 */
export function buildRequestBody(conn: Conn, p: ChatParams, stream: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: p.model,
    messages: p.messages,
    temperature: p.temperature,
    max_tokens: p.maxTokens,
    stream,
  };
  if (stream) body.stream_options = { include_usage: true };
  if (hostnameOf(conn) === 'openrouter.ai') {
    body.reasoning = { effort: p.reasoningEffort === 'off' ? 'none' : p.reasoningEffort };
  } else if (hostnameOf(conn) === 'api.deepseek.com') {
    body.thinking = { type: p.reasoningEffort === 'off' ? 'disabled' : 'enabled' };
  } else if (p.reasoningEffort !== 'off') {
    body.reasoning_effort = p.reasoningEffort;
  } else if (!noneRefused.has(pairKey(conn, p.model))) {
    body.reasoning_effort = 'none';
  }
  return body;
}

/** Extracts a readable detail from an error response body text. */
function errorDetail(text: string): string {
  try {
    const j = JSON.parse(text);
    if (j && typeof j === 'object') {
      if (typeof j.error?.message === 'string') return j.error.message;
      if (typeof j.error === 'string') return j.error;
      if (typeof j.message === 'string') return j.message;
    }
  } catch {
    // not JSON; fall through to raw text
  }
  return text.slice(0, 300);
}

/** Maps an OpenAI-style usage object to Usage. */
function mapUsage(u: Json): Usage {
  if (!u || typeof u !== 'object') return null;
  const out: NonNullable<Usage> = { promptTokens: u.prompt_tokens ?? 0, completionTokens: u.completion_tokens ?? 0 };
  const r = u.completion_tokens_details?.reasoning_tokens;
  if (typeof r === 'number') out.reasoningTokens = r;
  return out;
}

/** Turns an in-body error object into an LlmError. */
function bodyError(conn: Conn, err: Json): LlmError {
  const detail = typeof err === 'string' ? err : typeof err?.message === 'string' ? err.message : JSON.stringify(err);
  const status = typeof err?.code === 'number' ? err.code : null;
  return new LlmError(status === null ? `${conn.name}: ${detail}` : `${conn.name} ${status}: ${detail}`, conn.name, status, detail);
}

/** Formats a timeout length for messages (0.1, 30). */
function seconds(ms: number): string {
  return String(Math.round(ms / 100) / 10);
}

/**
 * One in-flight request: owns the AbortController, the idle timer and error mapping.
 * @param conn the connection (its timeout is the idle limit)
 * @param path the path under the base URL
 * @param init method and optional JSON body
 * @param signal a caller's abort signal
 * @param consume reads the successful response, calling touch on each sign of life
 * @param db the database the request is made for: its outbound policy (hosted mode) applies; null for none
 */
export async function request(
  conn: Conn,
  path: string,
  init: { method: string; body?: string },
  signal: AbortSignal | undefined,
  consume: (res: Response, touch: () => void) => Promise<void>,
  db: Database | null = null,
): Promise<void> {
  const ctrl = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, conn.timeoutMs);
  };
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  touch();
  const timeoutError = () => new TimeoutError(`${conn.name}: no response within ${seconds(conn.timeoutMs)}s`, conn.name);
  try {
    let res: Response;
    try {
      res = await outboundFetch(conn.trusted ? null : db, endpoint(conn, path), { ...init, headers: buildHeaders(conn), signal: ctrl.signal });
    } catch (e: any) {
      if (signal?.aborted) throw e;
      if (e instanceof OutboundRefused) throw new LlmError(`${conn.name}: ${e.message}`, conn.name, null, 'outbound-refused');
      if (timedOut) throw timeoutError();
      const cause = e?.code ?? e?.cause?.code ?? e?.message ?? String(e);
      const host = (() => {
        try {
          return new URL(conn.baseUrl).host;
        } catch {
          return conn.baseUrl;
        }
      })();
      throw new UnreachableError(`${conn.name}: cannot reach ${host} (${cause})`, conn.name, String(e?.message ?? e));
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const detail = errorDetail(text);
      throw new LlmError(`${conn.name} ${res.status}: ${detail}`, conn.name, res.status, detail);
    }
    touch();
    try {
      await consume(res, touch);
    } catch (e: any) {
      if (e instanceof CallbackError) throw e.original;
      if (e instanceof LlmError) throw e;
      const cause = e instanceof ReadError ? e.original : e;
      if (signal?.aborted) throw cause;
      if (timedOut) throw timeoutError();
      if (e instanceof ReadError) {
        throw new LlmError(`${conn.name}: ${e.what} ended unexpectedly`, conn.name, null, String((cause as any)?.message ?? cause));
      }
      throw e;
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Posts a chat body to /chat/completions. When a request that carried `reasoning_effort: 'none'` is answered with HTTP 400 (before any of
 * the answer was read), remembers that the (base URL, model) pair does not take it and sends the request once more without the field;
 * the retry's error is the one that surfaces.
 * @param conn Connection to use.
 * @param p Chat parameters.
 * @param stream Whether the body asks for streaming.
 * @param signal Optional abort signal.
 * @param consume Reads the successful response.
 * @param db The database the request is made for, or null.
 */
async function postChat(
  conn: Conn,
  p: ChatParams,
  stream: boolean,
  signal: AbortSignal | undefined,
  consume: (res: Response, touch: () => void) => Promise<void>,
  db: Database | null,
): Promise<void> {
  const body = buildRequestBody(conn, p, stream);
  let reached = false;
  const guarded = (res: Response, touch: () => void) => {
    reached = true;
    return consume(res, touch);
  };
  try {
    await request(conn, '/chat/completions', { method: 'POST', body: JSON.stringify(body) }, signal, guarded, db);
  } catch (e) {
    if (reached || !(e instanceof LlmError) || e.status !== 400 || body.reasoning_effort !== 'none') throw e;
    noneRefused.add(pairKey(conn, p.model));
    await request(conn, '/chat/completions', { method: 'POST', body: JSON.stringify(buildRequestBody(conn, p, stream)) }, signal, consume, db);
  }
}

/**
 * Lists the models a connection offers.
 * @param conn Connection to query.
 * @param db The database the request is made for (its outbound policy applies), or null.
 * @throws LlmError on any failure.
 */
export async function listModels(conn: Conn, db: Database | null = null): Promise<ModelInfo[]> {
  let out: ModelInfo[] = [];
  await request(conn, '/models', { method: 'GET' }, undefined, async (res) => {
    const text = await readText(res);
    // A 2xx that is not a model list (bad JSON, an HTML page, an object without data) is the same failing verdict.
    let j: Json;
    try {
      j = JSON.parse(text);
    } catch {
      throw new NotModelsError(conn.name, text.slice(0, 300));
    }
    if (!Array.isArray(j?.data)) throw new NotModelsError(conn.name, text.slice(0, 300));
    out = sortModels(j.data.map((m: Json) => ({ id: String(m.id), contextLength: typeof m.context_length === 'number' ? m.context_length : null })));
  }, db);
  return out;
}

/**
 * Sorts models alphabetically by id (case-insensitive, digits compared as numbers: "m2" before "m10"). Returns a new array.
 * @param models models in any order
 */
export function sortModels(models: ModelInfo[]): ModelInfo[] {
  return [...models].sort((a, b) => a.id.localeCompare(b.id, 'en', { sensitivity: 'base', numeric: true }));
}

/**
 * Sends a non-streaming chat completion.
 * @param conn Connection to use.
 * @param p Chat parameters.
 * @param db The database the request is made for (its outbound policy applies), or null.
 * @throws LlmError on any failure.
 */
export async function chatOnce(conn: Conn, p: ChatParams, db: Database | null = null): Promise<{ content: string; reasoning: string; usage: Usage; ms: number }> {
  const t0 = performance.now();
  let result = { content: '', reasoning: '', usage: null as Usage };
  await postChat(conn, p, false, undefined, async (res) => {
    const text = await readText(res);
    let j: Json;
    try {
      j = JSON.parse(text);
    } catch {
      throw new LlmError(`${conn.name}: unexpected response: ${text.slice(0, 300)}`, conn.name, null, text.slice(0, 300));
    }
    if (j?.error) throw bodyError(conn, j.error);
    const msg = j?.choices?.[0]?.message ?? {};
    result = {
      content: typeof msg.content === 'string' ? msg.content : '',
      reasoning: typeof msg.reasoning === 'string' ? msg.reasoning : typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '',
      usage: mapUsage(j?.usage),
    };
  }, db);
  return { ...result, ms: Math.round(performance.now() - t0) };
}

/**
 * Streams a chat completion, calling onDelta for each content/reasoning piece.
 * @param conn Connection to use.
 * @param p Chat parameters.
 * @param onDelta Receives each delta.
 * @param signal Optional abort signal; aborting rejects with an AbortError.
 * @param db The database the request is made for (its outbound policy applies), or null.
 * @throws LlmError on failure (including a stream that ends without [DONE] or finish_reason).
 */
export async function chatStream(
  conn: Conn,
  p: ChatParams,
  onDelta: (d: { content?: string; reasoning?: string }) => void,
  signal?: AbortSignal,
  db: Database | null = null,
): Promise<{ usage: Usage }> {
  let usage: Usage = null;
  await postChat(conn, p, true, signal, async (res, touch) => {
    if (!res.body) throw new LlmError(`${conn.name}: stream ended unexpectedly`, conn.name, null, 'no body');
    let finished = false;
    let done = false;
    const events = parseSSE(res.body, touch)[Symbol.asyncIterator]();
    while (true) {
      let next: IteratorResult<string>;
      try {
        next = await events.next();
      } catch (e) {
        throw new ReadError('stream', e);
      }
      if (next.done) break;
      const payload = next.value;
      if (payload.trim() === '[DONE]') {
        done = true;
        break;
      }
      let chunk: Json;
      try {
        chunk = JSON.parse(payload);
      } catch {
        continue;
      }
      if (chunk?.error) throw bodyError(conn, chunk.error);
      const u = mapUsage(chunk?.usage);
      if (u) usage = u;
      const choice = chunk?.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finished = true;
      const delta = choice.delta ?? {};
      const reasoning = typeof delta.reasoning === 'string' ? delta.reasoning : typeof delta.reasoning_content === 'string' ? delta.reasoning_content : undefined;
      const out: { content?: string; reasoning?: string } = {};
      if (reasoning) out.reasoning = reasoning;
      if (typeof delta.content === 'string' && delta.content !== '') out.content = delta.content;
      if (out.content !== undefined || out.reasoning !== undefined) {
        try {
          onDelta(out);
        } catch (e) {
          events.return?.()?.catch(() => {});
          throw new CallbackError(e);
        }
      }
    }
    if (!done && !finished) throw new LlmError(`${conn.name}: stream ended unexpectedly`, conn.name, null, 'no [DONE] or finish_reason');
  }, db);
  return { usage };
}
