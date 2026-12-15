import type { Database } from 'bun:sqlite';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** Seals a connection's API key for storage and opens it again for a request. */
export type KeyCodec = {
  /** The stored form of a key: `enc:v1:<nonce base64url>:<ciphertext+tag base64url>`. */
  seal(plain: string): string;
  /** The key a stored value holds; throws KeyUnreadable when it cannot be opened. */
  open(stored: string): string;
};

/** The prefix of a sealed key. */
export const SEALED_PREFIX = 'enc:v1:';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const B64URL = /^[A-Za-z0-9_-]+$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** A stored key that cannot be opened: not `enc:v1:`, sealed with another master key or for another user, or damaged. */
export class KeyUnreadable extends Error {
  /** Says only that the key could not be read, never why (nothing about the key or the master key). */
  constructor() {
    super('The stored key could not be read');
    this.name = 'KeyUnreadable';
  }
}

/**
 * Decodes base64url text, only in its one canonical spelling (so a changed character always changes the bytes).
 * @param text the text
 * @returns the bytes, or null when the text is not canonical base64url
 */
function fromBase64url(text: string): Buffer | null {
  if (!B64URL.test(text)) return null;
  const bytes = Buffer.from(text, 'base64url');
  return bytes.toString('base64url') === text ? bytes : null;
}

/**
 * A codec for one user's keys: AES-256-GCM under the master key, a fresh 12-byte nonce per value, and the user id as
 * associated data, so a value sealed for one user does not open for another.
 * @param masterKey the 32-byte master key
 * @param userId the user the keys belong to (bound in as associated data)
 * @throws Error when the master key is not 32 bytes
 */
export function makeCodec(masterKey: Uint8Array, userId: string): KeyCodec {
  if (masterKey.length !== KEY_BYTES) throw new Error(`The master key must be exactly ${KEY_BYTES} bytes`);
  const key = Buffer.from(masterKey);
  const aad = Buffer.from(userId, 'utf8');
  return {
    seal(plain) {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(aad);
      const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final(), cipher.getAuthTag()]);
      return `${SEALED_PREFIX}${nonce.toString('base64url')}:${body.toString('base64url')}`;
    },
    open(stored) {
      if (!stored.startsWith(SEALED_PREFIX)) throw new KeyUnreadable();
      const parts = stored.slice(SEALED_PREFIX.length).split(':');
      if (parts.length !== 2) throw new KeyUnreadable();
      const nonce = fromBase64url(parts[0]!);
      const body = fromBase64url(parts[1]!);
      if (!nonce || nonce.length !== NONCE_BYTES || !body || body.length < TAG_BYTES) throw new KeyUnreadable();
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, nonce);
        decipher.setAAD(aad);
        decipher.setAuthTag(body.subarray(body.length - TAG_BYTES));
        return Buffer.concat([decipher.update(body.subarray(0, body.length - TAG_BYTES)), decipher.final()]).toString('utf8');
      } catch {
        throw new KeyUnreadable();
      }
    },
  };
}

const CODEC_KEY = Symbol.for('openquire.policy.key-codec');
const slot = globalThis as unknown as Record<symbol, unknown>;
/** The codec per database, shared by every instance of this module (Vite can load it more than once). */
const codecs = (slot[CODEC_KEY] ??= new WeakMap<Database, KeyCodec>()) as WeakMap<Database, KeyCodec>;

/**
 * Sets (or with null removes) the key codec of a database. A database without one (local mode) stores keys as typed.
 * @param db the user's database
 * @param codec the codec, or null for none
 */
export function setKeyCodec(db: Database, codec: KeyCodec | null): void {
  if (codec) codecs.set(db, codec);
  else codecs.delete(db);
}

/**
 * The key codec of a database, or null when it has none (local mode).
 * @param db the database
 */
export function keyCodec(db: Database): KeyCodec | null {
  return codecs.get(db) ?? null;
}

/**
 * Reads the master key once at start: from OPENQUIRE_MASTER_KEY, or from the file OPENQUIRE_MASTER_KEY_FILE names
 * (exactly one of them), holding the base64 of exactly 32 bytes (surrounding white space is ignored).
 * @param env environment variables
 * @returns the 32-byte key
 * @throws Error in plain words when neither or both are set, the file cannot be read, or the value is not 32 bytes
 */
export function readMasterKey(env: Record<string, string | undefined>): Uint8Array {
  const inline = env.OPENQUIRE_MASTER_KEY?.trim() || '';
  const path = env.OPENQUIRE_MASTER_KEY_FILE?.trim() || '';
  if (!inline && !path) {
    throw new Error('Hosted mode needs OPENQUIRE_MASTER_KEY or OPENQUIRE_MASTER_KEY_FILE: the base64 of a 32-byte key (make one with: openssl rand -base64 32)');
  }
  if (inline && path) throw new Error('Set only one of OPENQUIRE_MASTER_KEY and OPENQUIRE_MASTER_KEY_FILE, not both');
  let text = inline;
  let what = 'OPENQUIRE_MASTER_KEY must be';
  if (path) {
    try {
      text = readFileSync(path, 'utf8').trim();
    } catch {
      throw new Error(`OPENQUIRE_MASTER_KEY_FILE cannot be read (${path})`);
    }
    what = 'OPENQUIRE_MASTER_KEY_FILE must hold';
  }
  if (!B64.test(text)) throw new Error(`${what} the base64 of exactly ${KEY_BYTES} bytes`);
  const bytes = Buffer.from(text, 'base64');
  if (bytes.length !== KEY_BYTES) throw new Error(`${what} the base64 of exactly ${KEY_BYTES} bytes (got ${bytes.length})`);
  return new Uint8Array(bytes);
}
