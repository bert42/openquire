import { expect, test } from 'bun:test';
import { get, importCard } from '../src/lib/server/characters/service';
import { exampleVoice, parseStCard, VOICE_MAX } from '../src/lib/server/import/st-card';
import { cardJson } from '../src/lib/text/st-card';
import { testDb } from './helpers/db';

const OWNER = 1;
const json = (card: unknown) => new TextEncoder().encode(JSON.stringify(card));

test("only the character's lines are kept, with her name for {{char}}; markers and the other speaker go", () => {
  const example = '<START>\n{{user}}: Are you hurt?\n{{char}}: *shrugs* It is a scratch. {{char}} has had worse.\n<START>\n{{user}}: And the map?\n{{char}}: Burned it.\n';
  expect(exampleVoice(example, 'Nova')).toBe('Example lines:\n*shrugs* It is a scratch. Nova has had worse.\nBurned it.');
});

test('the name as a label, <BOT>/<USER>, "You:" and lines that run on are understood; {{user}} stays to be filled later', () => {
  const example = 'You: Hello?\nNova: Who sent you,\nand why now?\n<USER>: Nobody.\n<BOT>: Then sit, {{user}}.\nnova:   Quietly.';
  expect(exampleVoice(example, 'Nova')).toBe('Example lines:\nWho sent you, and why now?\nThen sit, {{user}}.\nQuietly.');
});

test('an example without speaker labels is taken whole; a time like 10:30 is not a label', () => {
  expect(exampleVoice('<START>\n"We leave at 10:30," she said.\n\nShe never raised her voice.', 'Nova')).toBe('Example lines:\n"We leave at 10:30," she said.\nShe never raised her voice.');
});

test('nothing of hers gives no Voice', () => {
  expect(exampleVoice('', 'Nova')).toBe('');
  expect(exampleVoice('<START>\n{{user}}: Hello?\n', 'Nova')).toBe('');
  expect(exampleVoice('  \n<START>\n', 'Nova')).toBe('');
});

test('the lines are cut at a line end within the limit; one over-long line is cut at a word', () => {
  const line = 'word '.repeat(80).trim(); // 399 characters
  const voice = exampleVoice(Array.from({ length: 6 }, () => '{{char}}: ' + line).join('\n'), 'Nova');
  expect(voice.split('\n')).toEqual(['Example lines:', line, line, line]);
  const long = exampleVoice('{{char}}: ' + 'word '.repeat(400), 'Nova');
  expect(long.endsWith('word…')).toBe(true);
  expect(long.length).toBeLessThanOrEqual('Example lines:\n'.length + VOICE_MAX + 1);
});

test('a card import fills Voice from the example dialogue and keeps Personality as before', () => {
  const db = testDb();
  const card = json({ spec: 'chara_card_v2', data: { name: 'Nova', description: 'A pilot.', mes_example: '<START>\n{{user}}: Ready?\n{{char}}: Always.' } });
  expect(parseStCard(card).voice).toBe('Example lines:\nAlways.');
  expect(get(db, OWNER, importCard(db, OWNER, card, null).id)).toMatchObject({ name: 'Nova', personality: 'A pilot.', looks: '', voice: 'Example lines:\nAlways.' });
  expect(get(db, OWNER, importCard(db, OWNER, json({ name: 'Plain', description: 'D' }), null).id)).toMatchObject({ personality: 'D', voice: '' });
});

test("a card OpenQuire exported keeps its own Voice, whatever the example dialogue says", () => {
  const db = testDb();
  const own = cardJson({ name: 'Mara', personality: 'P', looks: 'L', voice: 'Short sentences.', tags: [] }) as { data: Record<string, unknown> };
  own.data.mes_example = '{{char}}: Not this.';
  expect(get(db, OWNER, importCard(db, OWNER, json(own), null).id)).toMatchObject({ personality: 'P', looks: 'L', voice: 'Short sentences.' });
});
