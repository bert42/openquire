import { deflateRawSync } from 'node:zlib';

/** One file of an archive: its relative path (`/` between parts) and its bytes. */
export type ZipFile = { name: string; data: Uint8Array };

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/**
 * The CRC-32 (IEEE) of some bytes, as a zip entry records it.
 * @param data the bytes
 */
function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Whether a name is a safe relative path inside an archive: not empty, no leading `/`, no backslash, colon or control
 * character, and no empty, `.` or `..` part.
 * @param name the entry's name
 */
function safeName(name: string): boolean {
  if (name === '' || name.startsWith('/') || /[\\:\u0000-\u001f\u007f]/.test(name)) return false;
  return name.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/**
 * A moment in MS-DOS form (local time, two-second steps), as zip headers record it.
 * @param d the moment
 */
function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * A zip archive (deflate, UTF-8 names, no directories entries needed). Throws on an unsafe or repeated name.
 * @param files the files, in the order they are stored
 * @returns the archive's bytes
 * @throws Error on an unsafe or repeated name, or an archive too large for a plain (non-zip64) zip
 */
export function zip(files: ZipFile[]): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const seen = new Set<string>();
  const { time, date } = dosTime(new Date());
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    if (!safeName(f.name)) throw new Error(`Not a safe name for a zip entry: ${JSON.stringify(f.name)}`);
    if (seen.has(f.name)) throw new Error(`A zip entry name is used twice: ${JSON.stringify(f.name)}`);
    seen.add(f.name);
    const name = enc.encode(f.name);
    const packed = deflateRawSync(f.data);
    const crc = crc32(f.data);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // the name is UTF-8
    lv.setUint16(8, 8, true); // deflate
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, packed.length, true);
    lv.setUint32(22, f.data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const entry = new Uint8Array(46 + name.length);
    const cv = new DataView(entry.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 8, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, packed.length, true);
    cv.setUint32(24, f.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    entry.set(name, 46);
    parts.push(local, packed);
    central.push(entry);
    offset += local.length + packed.length;
    if (offset > 0xfffffffe || f.data.length > 0xfffffffe) throw new Error('Too large for a zip archive');
  }
  if (files.length > 0xfffe) throw new Error('Too many files for a zip archive');
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + end.length);
  let at = 0;
  for (const p of [...parts, ...central, end]) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
