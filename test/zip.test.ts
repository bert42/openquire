import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { zip } from '../src/lib/server/export/zip';

/**
 * Reads a zip archive back by its central directory: each entry's name (UTF-8) and inflated data.
 * @param bytes the archive
 */
function unzipEntries(bytes: Uint8Array): { name: string; data: Uint8Array }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('no end of central directory');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const out: { name: string; data: Uint8Array }[] = [];
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    expect(view.getUint16(at + 8, true) & 0x0800).toBe(0x0800);
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const usize = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    expect(view.getUint32(local, true)).toBe(0x04034b50);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + size);
    const data = method === 8 ? new Uint8Array(inflateRawSync(raw)) : raw;
    expect(data.length).toBe(usize);
    out.push({ name, data });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const enc = new TextEncoder();

test('a zip of three files (empty, 1 MB of text, a non-ASCII name) reads back entry by entry', () => {
  const big = enc.encode('All work and no play. '.repeat(Math.ceil(1_048_576 / 22)).slice(0, 1_048_576));
  const files = [
    { name: 'empty.txt', data: new Uint8Array() },
    { name: 'stories/big.txt', data: big },
    { name: 'characters/1-élodie-日本.json', data: enc.encode('{"name":"Élodie"}') },
  ];
  const archive = zip(files);
  expect(archive[0]).toBe(0x50);
  expect(archive[1]).toBe(0x4b);
  // deflated: far smaller than the text it holds
  expect(archive.length).toBeLessThan(100_000);
  const back = unzipEntries(archive);
  expect(back.map((f) => f.name)).toEqual(files.map((f) => f.name));
  back.forEach((f, i) => expect(Buffer.from(f.data).equals(Buffer.from(files[i]!.data))).toBe(true));
});

test('unzip -t accepts the archive (when unzip is on the PATH)', async () => {
  const unzip = Bun.which('unzip');
  if (!unzip) return;
  const dir = mkdtempSync(join(tmpdir(), 'oq-zip-'));
  try {
    const path = join(dir, 'a.zip');
    writeFileSync(path, zip([{ name: 'a.txt', data: enc.encode('hello') }, { name: 'b/é.txt', data: enc.encode('x'.repeat(10_000)) }, { name: 'empty', data: new Uint8Array() }]));
    const p = Bun.spawnSync([unzip, '-t', path]);
    expect(p.exitCode).toBe(0);
    expect(p.stdout.toString()).toContain('No errors detected');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('zip refuses an unsafe or repeated name', () => {
  const one = (name: string) => ({ name, data: enc.encode('x') });
  for (const name of ['../x', 'a/../x', '/x', 'a\\b', '', 'a//b', './x']) expect(() => zip([one(name)])).toThrow();
  expect(() => zip([one('a.txt'), one('a.txt')])).toThrow();
});
