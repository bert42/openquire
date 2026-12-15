import { expect, test } from 'bun:test';
import { parseSheet, type Sheet } from '../src/lib/server/builder/reply';

const SHEET: Sheet = {
  name: 'Iris Vale',
  tags: ['gruff', 'poetic', 'lighthouse'],
  personality: 'She keeps the light and writes poems on tide tables.',
  looks: 'A woman of fifty, weathered, in oilskins.',
  voice: 'Short flat sentences. "The lamp\'s lit."',
};

const JSON_SHEET = JSON.stringify(SHEET);

test('a clean object reads exactly', () => {
  expect(parseSheet(JSON_SHEET)).toEqual({ readable: true, sheet: SHEET });
});

test('the same object inside a json fence reads', () => {
  expect(parseSheet(`\`\`\`json\n${JSON_SHEET}\n\`\`\``)).toEqual({ readable: true, sheet: SHEET });
});

test('the same object with a sentence before and after reads', () => {
  expect(parseSheet(`Here is the sheet.\n\n${JSON_SHEET}\n\nI hope it helps.`)).toEqual({ readable: true, sheet: SHEET });
});

test('tags as one comma-separated string are split and trimmed', () => {
  const parsed = parseSheet('{"name":"Iris","tags":"shy, bookish, slow burn","personality":"p","looks":"l","voice":"v"}');
  expect(parsed.sheet.tags).toEqual(['shy', 'bookish', 'slow burn']);
});

test('only the first 12 of 15 tags are kept', () => {
  const tags = Array.from({ length: 15 }, (_, i) => `tag${i + 1}`);
  const parsed = parseSheet(JSON.stringify({ ...SHEET, tags }));
  expect(parsed.sheet.tags).toEqual(tags.slice(0, 12));
});

test('a tag over 30 characters is dropped', () => {
  const long = 'x'.repeat(40);
  const parsed = parseSheet(JSON.stringify({ ...SHEET, tags: ['keep', long, 'also'] }));
  expect(parsed.sheet.tags).toEqual(['keep', 'also']);
});

test('duplicate tags ignoring case keep the first spelling', () => {
  const parsed = parseSheet(JSON.stringify({ ...SHEET, tags: ['Shy', 'shy', 'SHY', 'bold'] }));
  expect(parsed.sheet.tags).toEqual(['Shy', 'bold']);
});

test('a missing field comes back empty and the reply is still readable', () => {
  const parsed = parseSheet('{"name":"Iris","tags":["one"],"personality":"a person","looks":"a face"}');
  expect(parsed.readable).toBe(true);
  expect(parsed.sheet).toEqual({ name: 'Iris', tags: ['one'], personality: 'a person', looks: 'a face', voice: '' });
});

test('non-string fields come back empty', () => {
  const parsed = parseSheet('{"name":5,"tags":"a","personality":null,"looks":[],"voice":true}');
  expect(parsed.readable).toBe(true);
  expect(parsed.sheet).toEqual({ name: '', tags: ['a'], personality: '', looks: '', voice: '' });
});

test('text with no object is unreadable', () => {
  expect(parseSheet('I could not do that.')).toEqual({ readable: false, sheet: { name: '', tags: [], personality: '', looks: '', voice: '' } });
});

test('a bare array is unreadable, even when its items are objects', () => {
  expect(parseSheet('[]').readable).toBe(false);
  expect(parseSheet('["a","b"]').readable).toBe(false);
  expect(parseSheet('[{"name":"Iris"}]').readable).toBe(false);
});

test('an empty object with none of the five keys is unreadable', () => {
  expect(parseSheet('{}').readable).toBe(false);
  expect(parseSheet('{"other":"value"}').readable).toBe(false);
});
