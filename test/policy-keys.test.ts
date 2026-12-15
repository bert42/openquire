import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KeyUnreadable, keyCodec, makeCodec, readMasterKey, setKeyCodec } from '../src/lib/server/policy/keys';
import { openDb } from '../src/lib/server/db';

const MASTER = new Uint8Array(32).fill(1);
const OTHER = new Uint8Array(32).fill(2);
const USER = 'aaaaaaaaaaaaaaaaaaaa';
const KEY = 'sk-or-v1-0123456789abcdef';

test('a sealed key opens again, in the enc:v1 format', () => {
  const codec = makeCodec(MASTER, USER);
  const sealed = codec.seal(KEY);
  expect(sealed).toMatch(/^enc:v1:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]+$/);
  expect(sealed).not.toContain(KEY);
  expect(codec.open(sealed)).toBe(KEY);
  expect(codec.open(codec.seal(''))).toBe('');
});

test('two seals of one key differ (a fresh nonce each time)', () => {
  const codec = makeCodec(MASTER, USER);
  const a = codec.seal(KEY);
  const b = codec.seal(KEY);
  expect(a).not.toBe(b);
  expect(a.split(':')[2]).not.toBe(b.split(':')[2]);
});

test('a wrong master key, a wrong user id, a flipped character or a plain value cannot be opened', () => {
  const sealed = makeCodec(MASTER, USER).seal(KEY);
  expect(() => makeCodec(OTHER, USER).open(sealed)).toThrow(KeyUnreadable);
  expect(() => makeCodec(MASTER, 'bbbbbbbbbbbbbbbbbbbb').open(sealed)).toThrow(KeyUnreadable);
  const codec = makeCodec(MASTER, USER);
  // flip every character of the nonce and the ciphertext in turn
  const head = 'enc:v1:'.length;
  for (let i = head; i < sealed.length; i++) {
    if (sealed[i] === ':') continue;
    const flipped = sealed.slice(0, i) + (sealed[i] === 'A' ? 'B' : 'A') + sealed.slice(i + 1);
    expect(() => codec.open(flipped)).toThrow(KeyUnreadable);
  }
  for (const bad of [KEY, '', 'enc:v1:', 'enc:v1:abc', 'enc:v2:' + sealed.slice(head), sealed + ':x', sealed.slice(0, -4), sealed.replace(/:([^:]*)$/, ':$1==')]) {
    expect(() => codec.open(bad)).toThrow(KeyUnreadable);
  }
});

test('a master key must be 32 bytes', () => {
  expect(() => makeCodec(new Uint8Array(16), USER)).toThrow('32 bytes');
});

test('the codec is kept per database', () => {
  const a = openDb(':memory:');
  const b = openDb(':memory:');
  const codec = makeCodec(MASTER, USER);
  expect(keyCodec(a)).toBeNull();
  setKeyCodec(a, codec);
  expect(keyCodec(a)).toBe(codec);
  expect(keyCodec(b)).toBeNull();
  setKeyCodec(a, null);
  expect(keyCodec(a)).toBeNull();
});

test('readMasterKey: exactly one of the variable or the file, holding the base64 of 32 bytes', () => {
  const b64 = Buffer.from(MASTER).toString('base64');
  expect(readMasterKey({ OPENQUIRE_MASTER_KEY: b64 })).toEqual(MASTER);
  expect(readMasterKey({ OPENQUIRE_MASTER_KEY: ` ${b64}\n` })).toEqual(MASTER);
  const dir = mkdtempSync(join(tmpdir(), 'oq-master-'));
  const file = join(dir, 'master.key');
  writeFileSync(file, b64 + '\n');
  expect(readMasterKey({ OPENQUIRE_MASTER_KEY_FILE: file })).toEqual(MASTER);
  // neither
  expect(() => readMasterKey({})).toThrow('Hosted mode needs OPENQUIRE_MASTER_KEY or OPENQUIRE_MASTER_KEY_FILE');
  expect(() => readMasterKey({ OPENQUIRE_MASTER_KEY: '  ', OPENQUIRE_MASTER_KEY_FILE: '' })).toThrow('Hosted mode needs OPENQUIRE_MASTER_KEY or OPENQUIRE_MASTER_KEY_FILE');
  // both
  expect(() => readMasterKey({ OPENQUIRE_MASTER_KEY: b64, OPENQUIRE_MASTER_KEY_FILE: file })).toThrow('Set only one of OPENQUIRE_MASTER_KEY and OPENQUIRE_MASTER_KEY_FILE');
  // wrong length
  expect(() => readMasterKey({ OPENQUIRE_MASTER_KEY: Buffer.alloc(16).toString('base64') })).toThrow('OPENQUIRE_MASTER_KEY must be the base64 of exactly 32 bytes (got 16)');
  expect(() => readMasterKey({ OPENQUIRE_MASTER_KEY: Buffer.alloc(33).toString('base64') })).toThrow('exactly 32 bytes (got 33)');
  writeFileSync(file, Buffer.alloc(31).toString('base64'));
  expect(() => readMasterKey({ OPENQUIRE_MASTER_KEY_FILE: file })).toThrow('OPENQUIRE_MASTER_KEY_FILE must hold the base64 of exactly 32 bytes (got 31)');
  // not base64 at all
  expect(() => readMasterKey({ OPENQUIRE_MASTER_KEY: 'not a key!' })).toThrow('OPENQUIRE_MASTER_KEY must be the base64 of exactly 32 bytes');
  // a file that cannot be read
  expect(() => readMasterKey({ OPENQUIRE_MASTER_KEY_FILE: join(dir, 'missing') })).toThrow('OPENQUIRE_MASTER_KEY_FILE cannot be read');
});
