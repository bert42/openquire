import { expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { parseStCard } from '../src/lib/server/import/st-card';
import { importCard, get, create, setTags, saveField } from '../src/lib/server/characters/service';
import { cardDescription, cardFileName, cardJson, embedCard, type CardSheet } from '../src/lib/text/st-card';
import { testDb } from './helpers/db';

const OWNER = 1;
const SHEET: CardSheet = { name: 'Mara Quill', personality: 'Dry, exact, slow to trust. Née Ősz.', looks: 'Tall; a burn scar on the left hand.', voice: 'Short sentences.', tags: ['pilot', 'lead'] };

/** CRC32 of a PNG chunk's type and data. */
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** A PNG chunk with its correct CRC. */
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  new DataView(out.buffer).setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  new DataView(out.buffer).setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** A valid 1×1 PNG with the given extra chunks before IEND. */
function png(extra: Uint8Array[] = []): Uint8Array {
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, 1);
  new DataView(ihdr.buffer).setUint32(4, 1);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return new Uint8Array(Buffer.concat([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', new Uint8Array(deflateSync(new Uint8Array([0, 0, 0, 0, 0])))), ...extra, chunk('IEND', new Uint8Array())]));
}

/** Every chunk of a PNG as [type, data], checking each CRC. */
function chunks(bytes: Uint8Array): [string, Uint8Array][] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: [string, Uint8Array][] = [];
  let pos = 8;
  while (pos < bytes.length) {
    const length = view.getUint32(pos);
    expect(view.getUint32(pos + 8 + length)).toBe(crc32(bytes.subarray(pos + 4, pos + 8 + length)));
    out.push([Buffer.from(bytes.subarray(pos + 4, pos + 8)).toString('latin1'), bytes.subarray(pos + 8, pos + 8 + length)]);
    pos += 12 + length;
  }
  return out;
}

/** The decoded JSON of a card chunk. */
function cardIn(bytes: Uint8Array, key: string): { spec: string; spec_version: string; data: Record<string, unknown> } {
  const found = chunks(bytes).find(([type, data]) => type === 'tEXt' && Buffer.from(data).toString('latin1').startsWith(`${key}\0`));
  return JSON.parse(Buffer.from(Buffer.from(found![1].subarray(key.length + 1)).toString('latin1'), 'base64').toString('utf8'));
}

test('the description is Personality, then Looks and Voice under their words; blank fields are left out', () => {
  expect(cardDescription(SHEET)).toBe('Dry, exact, slow to trust. Née Ősz.\n\nAppearance: Tall; a burn scar on the left hand.\n\nVoice: Short sentences.');
  expect(cardDescription({ ...SHEET, looks: '  ', voice: '' })).toBe('Dry, exact, slow to trust. Née Ősz.');
  expect(cardDescription({ ...SHEET, personality: '', voice: '' })).toBe('Appearance: Tall; a burn scar on the left hand.');
});

test('the card JSON has the fields SillyTavern reads, in version 2 and 3', () => {
  const v2 = cardJson(SHEET) as { spec: string; spec_version: string; data: Record<string, unknown> };
  expect(v2.spec).toBe('chara_card_v2');
  expect(v2.spec_version).toBe('2.0');
  expect(v2.data).toMatchObject({ name: 'Mara Quill', tags: ['pilot', 'lead'], first_mes: '', scenario: '', system_prompt: '', mes_example: '', alternate_greetings: [] });
  expect(v2.data.extensions).toEqual({ openquire: { personality: SHEET.personality, looks: SHEET.looks, voice: SHEET.voice } });
  expect(v2.data.group_only_greetings).toBeUndefined();
  const v3 = cardJson(SHEET, 3) as typeof v2;
  expect(v3.spec).toBe('chara_card_v3');
  expect(v3.spec_version).toBe('3.0');
  expect(v3.data.group_only_greetings).toEqual([]);
});

test('a card written into a PNG is a valid PNG with both chunks before the end, and reads back', () => {
  const out = embedCard(png(), SHEET);
  const types = chunks(out).map(([type]) => type);
  expect(types).toEqual(['IHDR', 'IDAT', 'tEXt', 'tEXt', 'IEND']);
  expect(cardIn(out, 'chara').spec).toBe('chara_card_v2');
  expect(cardIn(out, 'ccv3').spec).toBe('chara_card_v3');
  expect(cardIn(out, 'chara').data.name).toBe('Mara Quill');
  const read = parseStCard(out);
  expect(read.name).toBe('Mara Quill');
  expect(read.description).toBe(cardDescription(SHEET));
  expect(read.systemPrompt).toBe('');
  expect(read.sheet).toEqual({ personality: SHEET.personality, looks: SHEET.looks, voice: SHEET.voice });
  expect(read.tags).toEqual(['pilot', 'lead']);
});

test('card chunks the picture already had are replaced, other text chunks stay', () => {
  const old = chunk('tEXt', new TextEncoder().encode(`chara\0${Buffer.from(JSON.stringify({ name: 'Old' })).toString('base64')}`));
  const oldV3 = chunk('tEXt', new TextEncoder().encode(`ccv3\0${Buffer.from(JSON.stringify({ data: { name: 'Older' } })).toString('base64')}`));
  const comment = chunk('tEXt', new TextEncoder().encode('Comment\0kept'));
  const out = embedCard(png([old, comment, oldV3]), SHEET);
  expect(chunks(out).map(([type]) => type)).toEqual(['IHDR', 'IDAT', 'tEXt', 'tEXt', 'tEXt', 'IEND']);
  expect(Buffer.from(chunks(out)[2]![1]).toString('latin1')).toBe('Comment\0kept');
  expect(parseStCard(out).name).toBe('Mara Quill');
});

test('bytes that are not a PNG are refused', () => {
  expect(() => embedCard(new TextEncoder().encode('RIFF....WEBPVP8 not a png at all'), SHEET)).toThrow('The picture is not a PNG.');
  expect(() => embedCard(png().subarray(0, 40), SHEET)).toThrow('The picture is not a PNG.');
});

test('the file name is the character name without characters a file system refuses', () => {
  expect(cardFileName('Mara Quill', 'png')).toBe('Mara Quill.png');
  expect(cardFileName(' A/B: "C"? ', 'json')).toBe('A B C.json');
  expect(cardFileName('  ', 'png')).toBe('character.png');
});

test('an exported card imports back into its own boxes with its tags', () => {
  const db = testDb();
  const id = create(db, OWNER, 'Mara Quill');
  saveField(db, OWNER, id, 'personality', SHEET.personality);
  saveField(db, OWNER, id, 'looks', SHEET.looks);
  saveField(db, OWNER, id, 'voice', SHEET.voice);
  setTags(db, OWNER, id, SHEET.tags);
  const sheet = get(db, OWNER, id)!;
  const card = embedCard(png(), { name: 'Mara Again', personality: sheet.personality, looks: sheet.looks, voice: sheet.voice, tags: sheet.tags });
  const back = importCard(db, OWNER, card, null);
  expect(back.droppedSystemPrompt).toBe(false);
  expect(get(db, OWNER, back.id)).toMatchObject({ name: 'Mara Again', personality: SHEET.personality, looks: SHEET.looks, voice: SHEET.voice, tags: ['pilot', 'lead'] });
});

test('an OpenQuire card with unruly tags still imports: long and repeated tags are dropped, twelve kept', () => {
  const db = testDb();
  const tags = ['a', 'A', ' ', 'x'.repeat(31), ...Array.from({ length: 14 }, (_, i) => `t${i}`)];
  const json = new TextEncoder().encode(JSON.stringify({ spec: 'chara_card_v2', data: { name: 'Tagged', description: 'merged', tags, extensions: { openquire: { personality: 'P', looks: 7, voice: 'V' } } } }));
  const { id } = importCard(db, OWNER, json, null);
  const got = get(db, OWNER, id)!;
  expect(got).toMatchObject({ personality: 'P', looks: '', voice: 'V' });
  expect(got.tags).toEqual(['a', ...Array.from({ length: 11 }, (_, i) => `t${i}`)]);
});

test('a card from elsewhere imports as before: the merged description as Personality, no tags', () => {
  const db = testDb();
  const json = new TextEncoder().encode(JSON.stringify({ spec: 'chara_card_v2', data: { name: 'Plain', description: 'D', tags: ['x'], extensions: { depth_prompt: {} } } }));
  expect(get(db, OWNER, importCard(db, OWNER, json, null).id)).toMatchObject({ personality: 'D', looks: '', voice: '', tags: [] });
});
