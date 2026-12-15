/** Builds a minimal PNG: signature, the given chunks (zero CRC; the parser ignores it), then IEND. */
export function makePng(chunks: { type: string; data: Uint8Array }[]): Uint8Array {
  const parts: Uint8Array[] = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])];
  for (const { type, data } of [...chunks, { type: 'IEND', data: new Uint8Array() }]) {
    const head = new Uint8Array(8);
    new DataView(head.buffer).setUint32(0, data.length);
    head.set(new TextEncoder().encode(type), 4);
    parts.push(head, data, new Uint8Array(4));
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A tEXt chunk holding key, a NUL byte and the base64 of the JSON of value. */
export function textChunk(key: string, value: unknown): { type: string; data: Uint8Array } {
  return { type: 'tEXt', data: new TextEncoder().encode(`${key}\0${Buffer.from(JSON.stringify(value)).toString('base64')}`) };
}
