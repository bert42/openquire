import type { CardExtension } from '#lib/text/st-card';

/**
 * A card as read: its name, the merged description, the character's own lines from its example dialogue (`voice`, ''
 * when it has none) and its system prompt. A card OpenQuire exported also carries the sheet's own fields (`sheet`)
 * and its tags.
 */
export type StCard = { name: string; description: string; voice: string; systemPrompt: string; sheet?: CardExtension; tags?: string[] };

/** The most characters of example lines a Voice takes: it is sent to the writer with every request. */
export const VOICE_MAX = 1500;
/** Heads the example lines in a Voice. */
export const VOICE_LEAD = 'Example lines:';

/**
 * The character's own lines of a card's example dialogue, as a Voice: under "Example lines:", one per line. The other
 * speaker's lines and the `<START>` markers are dropped and `{{char}}` becomes the name ({{user}} stays: it is filled
 * in when the cast is sent). An example with no speaker labels is taken whole. At most VOICE_MAX characters of lines,
 * cut at a line end (a single longer line at a word, with "…").
 * @param example the card's mes_example
 * @param name the character's name
 * @returns the Voice text, or '' when the example holds no line of hers
 */
export function exampleVoice(example: string, name: string): string {
  const who = name.trim();
  const named = (text: string) => text.replace(/\{\{char\}\}|<bot>/gi, who || 'the character');
  const rows = example
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter((row) => row !== '' && !/^<start>$/i.test(row));
  const label = /^(\{\{char\}\}|\{\{user\}\}|<bot>|<user>|[^:\n]{1,40}?)\s*:\s*(.*)$/i;
  const isChar = (speaker: string) => /^(\{\{char\}\}|<bot>)$/i.test(speaker) || (who !== '' && speaker.toLowerCase() === who.toLowerCase());
  const isUser = (speaker: string) => /^(\{\{user\}\}|<user>|you|user)$/i.test(speaker);
  const labelled = rows.some((row) => {
    const m = label.exec(row);
    return m !== null && (isChar(m[1]!) || isUser(m[1]!));
  });
  let lines: string[] = [];
  if (!labelled) lines = rows.map(named);
  else {
    let speaking: 'char' | 'other' | null = null;
    for (const row of rows) {
      const m = label.exec(row);
      if (m && (isChar(m[1]!) || isUser(m[1]!))) {
        speaking = isChar(m[1]!) ? 'char' : 'other';
        if (speaking === 'char' && m[2]!.trim() !== '') lines.push(named(m[2]!.trim()));
      } else if (speaking === 'char') {
        // a line with no label goes on with whoever spoke last
        if (lines.length > 0) lines[lines.length - 1] += ' ' + named(row);
        else lines.push(named(row));
      }
    }
  }
  const kept: string[] = [];
  let size = 0;
  for (const line of lines) {
    if (size + line.length + 1 > VOICE_MAX) break;
    kept.push(line);
    size += line.length + 1;
  }
  if (kept.length === 0 && lines.length > 0) kept.push(lines[0]!.slice(0, VOICE_MAX).replace(/\s+\S*$/, '') + '…');
  return kept.length === 0 ? '' : VOICE_LEAD + '\n' + kept.join('\n');
}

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
  const read: StCard = { name: str(card.name), description: parts.filter((p) => p.trim() !== '').join('\n\n'), voice: exampleVoice(str(card.mes_example), str(card.name)), systemPrompt: str(card.system_prompt) };
  const own = (card.extensions as { openquire?: unknown } | null | undefined)?.openquire;
  if (own !== null && typeof own === 'object') {
    const o = own as Record<string, unknown>;
    read.sheet = { personality: str(o.personality), looks: str(o.looks), voice: str(o.voice) };
    read.tags = Array.isArray(card.tags) ? card.tags.filter((t): t is string => typeof t === 'string') : [];
  }
  return read;
}
