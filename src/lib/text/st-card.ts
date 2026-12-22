/**
 * Writing a SillyTavern character card from a character sheet. Pure and free of Node APIs, so the browser builds the
 * file and the tests read it back with the server's parser.
 */

/** The sheet fields a card is written from. */
export type CardSheet = { name: string; personality: string; looks: string; voice: string; tags: string[] };

/** The sheet's own fields as a card carries them under `extensions.openquire`, so an import here restores each box. */
export type CardExtension = { personality: string; looks: string; voice: string };

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** The tEXt keys a card lives under: version 2 and version 3. */
const CARD_KEYS = ['chara', 'ccv3'];

/**
 * The card's description: Personality, then Looks under "Appearance:" and Voice under "Voice:"; blank fields are left out.
 * @param sheet the character sheet
 */
export function cardDescription(sheet: CardSheet): string {
  const looks = sheet.looks.trim();
  const voice = sheet.voice.trim();
  return [sheet.personality.trim(), looks ? `Appearance: ${looks}` : '', voice ? `Voice: ${voice}` : ''].filter((part) => part !== '').join('\n\n');
}

/**
 * The card as SillyTavern reads it. First message, scenario and system prompt stay empty: a sheet has no such fields.
 * @param sheet the character sheet
 * @param version 2 for `chara_card_v2`, 3 for `chara_card_v3`
 */
export function cardJson(sheet: CardSheet, version: 2 | 3 = 2): Record<string, unknown> {
  const extension: CardExtension = { personality: sheet.personality, looks: sheet.looks, voice: sheet.voice };
  const data: Record<string, unknown> = {
    name: sheet.name,
    description: cardDescription(sheet),
    personality: '',
    scenario: '',
    first_mes: '',
    mes_example: '',
    creator_notes: 'Exported from OpenQuire.',
    system_prompt: '',
    post_history_instructions: '',
    alternate_greetings: [],
    tags: [...sheet.tags],
    creator: '',
    character_version: '',
    extensions: { openquire: extension },
  };
  if (version === 3) data.group_only_greetings = [];
  return version === 3 ? { spec: 'chara_card_v3', spec_version: '3.0', data } : { spec: 'chara_card_v2', spec_version: '2.0', data };
}

/**
 * A file name for the card: the character's name with anything a file system dislikes replaced, or "character".
 * @param name the character's name
 * @param extension 'png' or 'json'
 */
export function cardFileName(name: string, extension: 'png' | 'json'): string {
  const base = name
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return `${base || 'character'}.${extension}`;
}

/** CRC32 of a PNG chunk's type and data. */
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** Base64 of a text's UTF-8 bytes, without Node's Buffer. */
function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** A tEXt chunk holding `key\0value` (both Latin-1) with its CRC. */
function textChunk(key: string, value: string): Uint8Array {
  const length = key.length + 1 + value.length;
  const out = new Uint8Array(12 + length);
  const view = new DataView(out.buffer);
  view.setUint32(0, length);
  out.set([0x74, 0x45, 0x58, 0x74], 4);
  for (let i = 0; i < key.length; i++) out[8 + i] = key.charCodeAt(i);
  for (let i = 0; i < value.length; i++) out[9 + key.length + i] = value.charCodeAt(i);
  view.setUint32(8 + length, crc32(out.subarray(4, 8 + length)));
  return out;
}

/**
 * Writes the card into a PNG: a `chara` chunk (version 2) and a `ccv3` chunk (version 3) before the end of the image.
 * Card chunks the image already carried are dropped.
 * @param png the picture as PNG bytes
 * @param sheet the character sheet
 * @returns the PNG with the card inside
 * @throws Error when the bytes are not a readable PNG
 */
export function embedCard(png: Uint8Array, sheet: CardSheet): Uint8Array {
  if (png.length < 20 || !PNG_SIGNATURE.every((b, i) => png[i] === b)) throw new Error('The picture is not a PNG.');
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const parts: Uint8Array[] = [png.subarray(0, 8)];
  let pos = 8;
  let ended = false;
  while (pos + 12 <= png.length) {
    const length = view.getUint32(pos);
    const end = pos + 12 + length;
    if (end > png.length) break;
    const type = String.fromCharCode(...png.subarray(pos + 4, pos + 8));
    if (type === 'IEND') {
      parts.push(textChunk('chara', base64Utf8(JSON.stringify(cardJson(sheet, 2)))), textChunk('ccv3', base64Utf8(JSON.stringify(cardJson(sheet, 3)))), png.subarray(pos, end));
      ended = true;
      break;
    }
    const isCard = type === 'tEXt' && CARD_KEYS.some((key) => key.split('').every((ch, i) => png[pos + 8 + i] === ch.charCodeAt(0)) && png[pos + 8 + key.length] === 0);
    if (!isCard) parts.push(png.subarray(pos, end));
    pos = end;
  }
  if (!ended) throw new Error('The picture is not a PNG.');
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
