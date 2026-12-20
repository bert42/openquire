import { expect, test } from 'bun:test';
import { nameKey, parseCastSuggestions, type ParsedCastSuggestion } from '../src/lib/server/castsuggest/reply';

const one = (over: object = {}) => ({ character: 'Mara', field: 'looks', op: 'add', old: '', new: 'A scar over the left eye.', reason: 'Hurt in the fire.', chapter: 4, ...over });
const parsed = (over: Partial<ParsedCastSuggestion> = {}): ParsedCastSuggestion => ({ character: 'Mara', field: 'looks', op: 'add', old: '', new: 'A scar over the left eye.', reason: 'Hurt in the fire.', chapter: 4, ...over });

test('a plain object reply is read', () => {
  expect(parseCastSuggestions(JSON.stringify({ suggestions: [one()] }))).toEqual([parsed()]);
});

test('a fenced reply, a prose-wrapped one and a bare array read alike', () => {
  const body = JSON.stringify({ suggestions: [one({ op: 'remove', new: '', old: 'Unmarked.' })] });
  const expected = [parsed({ op: 'remove', new: '', old: 'Unmarked.' })];
  expect(parseCastSuggestions('```json\n' + body + '\n```')).toEqual(expected);
  expect(parseCastSuggestions('Here you go:\n' + body + '\nDone.')).toEqual(expected);
  expect(parseCastSuggestions(JSON.stringify([one({ op: 'remove', new: '', old: 'Unmarked.' })]))).toEqual(expected);
});

test('an unreadable reply is null; an empty list is an empty array', () => {
  expect(parseCastSuggestions('I could not do that.')).toBeNull();
  expect(parseCastSuggestions('')).toBeNull();
  expect(parseCastSuggestions('{"suggestions":[]}')).toEqual([]);
});

test('"in this story" means story, in any case; the field name is read leniently', () => {
  const list = parseCastSuggestions(
    JSON.stringify({ suggestions: [one({ field: 'In this story' }), one({ field: ' IN THIS STORY ' }), one({ field: 'story' }), one({ field: 'Voice' })] }),
  )!;
  expect(list.map((s) => s.field)).toEqual(['story', 'story', 'story', 'voice']);
});

test('suggestions are dropped by the reply rules', () => {
  const list = parseCastSuggestions(
    JSON.stringify({
      suggestions: [
        one(),
        one({ field: 'name' }),
        one({ field: 'tags' }),
        one({ field: 7 }),
        one({ op: 'move' }),
        one({ character: '  ' }),
        one({ character: 5 }),
        one({ op: 'add', new: ' ' }),
        one({ op: 'replace', old: 'x', new: '' }),
        one({ op: 'replace', old: ' ', new: 'y' }),
        one({ op: 'remove', old: '' }),
        one({ op: 'replace', old: 'same', new: ' same ' }),
        'text',
        null,
        one({ op: 'replace', old: 'Unmarked.', new: 'Scarred.' }),
      ],
    }),
  )!;
  expect(list).toEqual([parsed(), parsed({ op: 'replace', old: 'Unmarked.', new: 'Scarred.' })]);
});

test('the character is kept as written, outer space gone; chapter is a positive whole number or null', () => {
  const list = parseCastSuggestions(
    JSON.stringify({ suggestions: [one({ character: '  Mara  Quill ', chapter: 7.9 }), one({ chapter: '12' }), one({ chapter: 0 }), one({ chapter: 'x' }), one({ chapter: undefined })] }),
  )!;
  expect(list.map((s) => [s.character, s.chapter])).toEqual([
    ['Mara  Quill', 7],
    ['Mara', 12],
    ['Mara', null],
    ['Mara', null],
    ['Mara', null],
  ]);
});

test('outer newlines of the passages are dropped, inner ones kept; a missing reason is empty', () => {
  const [s] = parseCastSuggestions(JSON.stringify({ suggestions: [one({ op: 'replace', old: '\nline one\nline two\n', new: '\nline\n', reason: undefined })] }))!;
  expect(s).toMatchObject({ old: 'line one\nline two', new: 'line', reason: '' });
});

test('at most 60 suggestions are kept', () => {
  const list = parseCastSuggestions(JSON.stringify({ suggestions: Array.from({ length: 61 }, (_, i) => one({ new: 'Fact ' + i + '.' })) }))!;
  expect(list).toHaveLength(60);
  expect(list[59]!.new).toBe('Fact 59.');
});

test('nameKey folds case and whitespace so a reply can name a member loosely', () => {
  expect(nameKey('  Mara   QUILL ')).toBe(nameKey('mara quill'));
  expect(nameKey('Mara')).not.toBe(nameKey('Marah'));
});
