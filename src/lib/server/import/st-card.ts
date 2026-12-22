import type { CardExtension } from '#lib/text/st-card';

/**
 * A card as read: its name, the merged description and its system prompt. A card OpenQuire exported also carries the
 * sheet's own fields (`sheet`) and its tags.
 */
export type StCard = { name: string; description: string; systemPrompt: string; sheet?: CardExtension; tags?: string[] };

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Finds the base64 payload of a tEXt chunk with the given key, or null. */
function pngText(bytes: Uint8Array, wanted: string): string | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  while (pos + 8 <= bytes.length) {
    const length = view.getUint32(pos);
    const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
    const data = bytes.subarray(pos + 8, pos + 8 + length);
    if (type === 'tEXt') {
      const nul = data.indexOf(0);
      if (nul > 0 && Buffer.from(data.subarray(0, nul)).toString('latin1') === wanted) return Buffer.from(data.subarray(nul + 1)).toString('latin1');
    }
    if (type === 'IEND') break;
    pos += 12 + length;
  }
  return null;
}

/** Text of the card JSON inside a PNG (ccv3 first, then chara). */
function jsonFromPng(bytes: Uint8Array): string {
  const payload = pngText(bytes, 'ccv3') ?? pngText(bytes, 'chara');
  if (payload === null) throw new Error('No character data found in this PNG');
  return Buffer.from(payload, 'base64').toString('utf8');
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * Reads a SillyTavern character card (PNG with embedded data, or plain JSON).
 * @param bytes the file contents
 * @throws Error when the file holds no readable character data
 */
export function parseStCard(bytes: Uint8Array): StCard {
  const isPng = PNG_SIGNATURE.every((b, i) => bytes[i] === b);
  const text = isPng ? jsonFromPng(bytes) : new TextDecoder().decode(bytes);
  let parsed: { data?: Record<string, unknown> } & Record<string, unknown>;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('This file does not contain valid character JSON');
  }
  const card = (parsed?.data ?? parsed) as Record<string, unknown>;
  if (card === null || typeof card !== 'object') throw new Error('This file does not contain valid character JSON');
  const parts = [str(card.description), card.personality ? `Personality: ${str(card.personality)}` : '', card.scenario ? `Scenario: ${str(card.scenario)}` : ''];
  const read: StCard = { name: str(card.name), description: parts.filter((p) => p.trim() !== '').join('\n\n'), systemPrompt: str(card.system_prompt) };
  const own = (card.extensions as { openquire?: unknown } | null | undefined)?.openquire;
  if (own !== null && typeof own === 'object') {
    const o = own as Record<string, unknown>;
    read.sheet = { personality: str(o.personality), looks: str(o.looks), voice: str(o.voice) };
    read.tags = Array.isArray(card.tags) ? card.tags.filter((t): t is string => typeof t === 'string') : [];
  }
  return read;
}
