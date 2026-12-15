import { expect, test } from 'bun:test';
import { parseSuggestions } from '../src/lib/server/notes/reply';

const one = (over: object = {}) => ({ op: 'add', section: 'People', old: '', new: '- Mara keeps the ledger.', reason: 'She does.', ...over });

test('a plain object reply is read', () => {
  expect(parseSuggestions(JSON.stringify({ suggestions: [one()] }))).toEqual({
    readable: true,
    suggestions: [{ op: 'add', section: 'People', old: '', next: '- Mara keeps the ledger.', reason: 'She does.' }],
  });
});

test('a fenced reply, a prose-wrapped one and a bare array read alike', () => {
  const body = JSON.stringify({ suggestions: [one({ op: 'remove', new: '', old: '- the old line' })] });
  const expected = { readable: true, suggestions: [{ op: 'remove' as const, section: 'People', old: '- the old line', next: '', reason: 'She does.' }] };
  expect(parseSuggestions(`\`\`\`json\n${body}\n\`\`\``)).toEqual(expected);
  expect(parseSuggestions(`Here you go:\n${body}\nDone.`)).toEqual(expected);
  expect(parseSuggestions(JSON.stringify([one({ op: 'remove', new: '', old: '- the old line' })]))).toEqual(expected);
});

test('a reply with no suggestions list is unreadable; an empty list reads as none', () => {
  expect(parseSuggestions('I could not do that.')).toEqual({ readable: false, suggestions: [] });
  expect(parseSuggestions('{"suggestions":[]}')).toEqual({ readable: true, suggestions: [] });
});

test('suggestions are dropped by the reply rules', () => {
  const reply = JSON.stringify({
    suggestions: [
      one(),
      one({ op: 'move' }),
      one({ op: 'add', new: '   ' }),
      one({ op: 'replace', old: '  ' }),
      one({ op: 'replace', old: '- same', new: ' - same ' }),
      one({ op: 'remove', old: '' }),
      'not an object',
      one({ op: 'replace', section: 7, old: '- old', new: '\n- new\n', reason: 42 }),
    ],
  });
  expect(parseSuggestions(reply).suggestions).toEqual([
    { op: 'add', section: 'People', old: '', next: '- Mara keeps the ledger.', reason: 'She does.' },
    // outer newlines are gone; a non-string section is '' and a non-string reason too
    { op: 'replace', section: '', old: '- old', next: '- new', reason: '' },
  ]);
});

test('at most 60 suggestions are kept', () => {
  const many = Array.from({ length: 70 }, (_, i) => one({ new: `- fact ${i}` }));
  expect(parseSuggestions(JSON.stringify({ suggestions: many })).suggestions).toHaveLength(60);
});
