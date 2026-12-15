import type { Database } from 'bun:sqlite';
import { type Conn, LlmError } from '../llm/client';
import { KeyUnreadable, keyCodec } from '../policy/keys';
import { outboundPolicy } from '../policy/outbound';

/** Shown when a hosted connection names an environment variable for its key. */
export const ENV_KEY_REFUSED_TEXT = 'API keys from environment variables are not available here.';
/** Shown when a hosted connection's stored key cannot be opened (plain text from before, another user's, damaged). */
export const KEY_UNREADABLE_TEXT = "This connection's key could not be read. Enter it again.";

export type ConnectionRow = {
  id: number;
  name: string;
  base_url: string;
  api_key: string | null;
  api_key_env: string | null;
  timeout_ms: number;
  extra_headers: string;
  test_status: 'works' | 'failing' | null;
  tested_at: string | null;
  model_count: number | null;
  test_error: string | null;
};

export type ConnectionInput = {
  id?: number;
  name: string;
  baseUrl: string;
  apiKey?: string;
  apiKeyEnv?: string;
  timeoutMs?: number;
  extraHeaders?: string;
};

export const DEFAULT_TIMEOUT_MS = 120000;
export const EXTRA_HEADERS_HINT = 'Extra headers must be a JSON object, e.g. {"HTTP-Referer": "http://localhost"}';

/**
 * Parses an extra-headers JSON string; it must be an object whose values are all strings.
 * @param text JSON text (blank means no headers).
 * @returns the headers object.
 * @throws Error with the user-facing hint when the text is invalid.
 */
export function parseExtraHeaders(text: string): Record<string, string> {
  if (text.trim() === '') return {};
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error(EXTRA_HEADERS_HINT);
  }
  if (!v || typeof v !== 'object' || Array.isArray(v) || !Object.values(v).every((x) => typeof x === 'string')) {
    throw new Error(EXTRA_HEADERS_HINT);
  }
  return v as Record<string, string>;
}

/** Saved connection data access. */
export const connections = {
  /**
   * Lists all connections ordered by name.
   * @param db open database
   */
  list(db: Database): ConnectionRow[] {
    return db.query('SELECT id, name, base_url, api_key, api_key_env, timeout_ms, extra_headers, test_status, tested_at, model_count, test_error FROM connections ORDER BY name COLLATE NOCASE').all() as ConnectionRow[];
  },

  /**
   * Fetches one connection.
   * @param db open database
   * @param id connection id
   */
  get(db: Database, id: number): ConnectionRow | null {
    return (db.query('SELECT id, name, base_url, api_key, api_key_env, timeout_ms, extra_headers, test_status, tested_at, model_count, test_error FROM connections WHERE id = ?').get(id) as ConnectionRow | null) ?? null;
  },

  /**
   * Creates or updates a connection. The env var name is authoritative: setting it clears the stored key.
   * A blank apiKey (with no env var) keeps the stored key. With a key codec on the database (hosted mode) a new key is
   * stored sealed. Every save clears the stored test outcome: the test that follows a save sets the new one.
   * @param db open database
   * @param input connection fields; `id` present means update
   * @returns the connection id
   */
  save(db: Database, input: ConnectionInput): number {
    const env = input.apiKeyEnv?.trim() || null;
    const plain = input.apiKey?.trim() || null;
    const codec = keyCodec(db);
    const key = plain !== null && codec ? codec.seal(plain) : plain;
    const timeout = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const headers = input.extraHeaders?.trim() || '{}';
    if (input.id === undefined) {
      const r = db
        .query('INSERT INTO connections (name, base_url, api_key, api_key_env, timeout_ms, extra_headers, test_status, tested_at, model_count, test_error) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)')
        .run(input.name, input.baseUrl, env ? null : key, env, timeout, headers);
      return Number(r.lastInsertRowid);
    }
    const existing = connections.get(db, input.id);
    if (!existing) throw new Error(`Connection ${input.id} does not exist`);
    const nextKey = env ? null : (key ?? existing.api_key);
    db.query("UPDATE connections SET name = ?, base_url = ?, api_key = ?, api_key_env = ?, timeout_ms = ?, extra_headers = ?, test_status = NULL, tested_at = NULL, model_count = NULL, test_error = NULL, updated_at = datetime('now') WHERE id = ?").run(
      input.name,
      input.baseUrl,
      nextKey,
      env,
      timeout,
      headers,
      input.id,
    );
    return input.id;
  },

  /**
   * Stores the outcome of the last test of a connection (and when it ran).
   * @param db open database
   * @param id connection id
   * @param outcome `works` with the model count, or `failing` with the message (and hint, on a second line)
   */
  recordTest(db: Database, id: number, outcome: { status: 'works'; models: number } | { status: 'failing'; error: string }): void {
    if (outcome.status === 'works') {
      db.query("UPDATE connections SET test_status = 'works', tested_at = datetime('now'), model_count = ?, test_error = NULL WHERE id = ?").run(outcome.models, id);
      return;
    }
    db.query("UPDATE connections SET test_status = 'failing', tested_at = datetime('now'), model_count = NULL, test_error = ? WHERE id = ?").run(outcome.error, id);
  },

  /**
   * Deletes a connection (characters referencing it are set to no connection).
   * @param db open database
   * @param id connection id
   */
  remove(db: Database, id: number): void {
    db.query('DELETE FROM connections WHERE id = ?').run(id);
  },
};

/**
 * The named environment variable a connection's key comes from is unset (or empty).
 */
export class EnvNotSetError extends LlmError {
  /**
   * @param connection the connection's name
   * @param variable the environment variable's name
   */
  constructor(
    connection: string,
    readonly variable: string,
  ) {
    super(`${connection}: environment variable ${variable} is not set`, connection, null, `${connection}: environment variable ${variable} is not set`);
    this.name = 'EnvNotSetError';
  }
}

/** A connection naming an environment variable for its key where that is not allowed (hosted mode). */
export class EnvKeyRefusedError extends LlmError {
  /**
   * @param connection the connection's name
   */
  constructor(connection: string) {
    super(`${connection}: ${ENV_KEY_REFUSED_TEXT}`, connection, null, 'env-key-refused');
    this.name = 'EnvKeyRefusedError';
  }
}

/** A connection whose stored key cannot be opened with the database's key codec (hosted mode); nothing is sent. */
export class KeyUnreadableError extends LlmError {
  /**
   * @param connection the connection's name
   */
  constructor(connection: string) {
    super(`${connection}: ${KEY_UNREADABLE_TEXT}`, connection, null, 'key-unreadable');
    this.name = 'KeyUnreadableError';
  }
}

/**
 * The key a row stores, opened with the database's key codec when it has one (hosted mode); as stored otherwise.
 * @param row stored connection
 * @param db the database the row comes from, or null for none
 * @returns the key, or null when the row stores none
 * @throws KeyUnreadableError when the database has a codec and the stored value cannot be opened
 */
export function storedKey(row: ConnectionRow, db: Database | null): string | null {
  const codec = db ? keyCodec(db) : null;
  if (row.api_key === null || !codec) return row.api_key;
  try {
    return codec.open(row.api_key);
  } catch (e) {
    if (e instanceof KeyUnreadable) throw new KeyUnreadableError(row.name);
    throw e;
  }
}

/**
 * Turns a stored row into a ready-to-use Conn, reading the key from the environment when configured. When the
 * database has an outbound policy (hosted mode) a row naming an environment variable is refused and the environment is
 * never read; when it has a key codec, the stored key is opened first, and one that cannot be opened is refused.
 * @param row stored connection
 * @param env environment variables
 * @param db the database the row comes from (required, so a caller cannot skip the codec and the policy by forgetting it), or null for none
 * @throws EnvNotSetError when the named environment variable is unset or empty
 * @throws EnvKeyRefusedError when the row names a variable and the database has an outbound policy
 * @throws KeyUnreadableError when the database has a key codec and the stored key cannot be opened
 */
export function resolveConn(row: ConnectionRow, env: Record<string, string | undefined>, db: Database | null): Conn {
  if (row.api_key_env && db && outboundPolicy(db)) throw new EnvKeyRefusedError(row.name);
  let apiKey: string | null;
  if (!row.api_key_env) apiKey = storedKey(row, db);
  else {
    const v = env[row.api_key_env];
    if (!v) throw new EnvNotSetError(row.name, row.api_key_env);
    apiKey = v;
  }
  let extraHeaders: Record<string, string>;
  try {
    extraHeaders = parseExtraHeaders(row.extra_headers);
  } catch {
    const msg = `${row.name}: stored extra headers are not a valid JSON object`;
    throw new LlmError(msg, row.name, null, msg);
  }
  return { name: row.name, baseUrl: row.base_url, apiKey, timeoutMs: row.timeout_ms, extraHeaders };
}

/**
 * Masks an API key for display: first 6 characters, an ellipsis, last 4. Short keys are fully hidden.
 * @param key the secret key
 */
export function maskKey(key: string): string {
  if (key.length <= 10) return '••••';
  return `${key.slice(0, 6)}…${key.slice(-4)}`;
}

/**
 * A row's stored key masked for display (opened first when the database has a key codec); a key that cannot be opened
 * is fully hidden.
 * @param row stored connection
 * @param db the database the row comes from
 * @returns the masked key, or null when the row stores none
 */
export function maskedKeyOf(row: ConnectionRow, db: Database): string | null {
  try {
    const key = storedKey(row, db);
    return key === null ? null : maskKey(key);
  } catch (e) {
    if (e instanceof KeyUnreadableError) return '••••';
    throw e;
  }
}
