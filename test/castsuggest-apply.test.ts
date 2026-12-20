import { expect, test } from 'bun:test';
import { applicable, applyChange, type CastChange } from '../src/lib/server/castsuggest/apply';
import { fillNames } from '../src/lib/server/workbench/context';

const add = (text: string): CastChange => ({ op: 'add', old: '', new: text });
const replace = (old: string, text: string): CastChange => ({ op: 'replace', old, new: text });
const remove = (old: string): CastChange => ({ op: 'remove', old, new: '' });
const fill = (raw: string) => fillNames(raw, 'Mara', 'Bert');

test('add to blank text gives the new text alone, trimmed', () => {
  expect(applyChange('', add('  Left-handed.\n'))).toBe('Left-handed.');
  expect(applyChange('  \n', add('Left-handed.'))).toBe('Left-handed.');
});

test('add to prose joins with one space; to a list or multi-line text with a newline', () => {
  expect(applyChange('Quiet and exact.', add('Afraid of fire.'))).toBe('Quiet and exact. Afraid of fire.');
  expect(applyChange('Quiet.\nExact.', add('Afraid of fire.'))).toBe('Quiet.\nExact.\nAfraid of fire.');
  expect(applyChange('- quiet\n- exact', add('- afraid of fire'))).toBe('- quiet\n- exact\n- afraid of fire');
  expect(applyChange('- quiet', add('afraid of fire'))).toBe('- quiet\nafraid of fire');
});

test('add does not double a separator the text already ends with', () => {
  expect(applyChange('Quiet. ', add('Afraid.'))).toBe('Quiet. Afraid.');
  expect(applyChange('Quiet.\n', add('Afraid.'))).toBe('Quiet.\nAfraid.');
  expect(applyChange('Quiet.\r\nExact.', add('Afraid.'))).toBe('Quiet.\r\nExact.\r\nAfraid.');
});

test('add with a blank new text cannot be applied', () => {
  expect(applyChange('Quiet.', add('  '))).toBeNull();
  expect(applicable('Quiet.', add(''))).toBe(false);
});

test('replace acts on the first occurrence only and keeps every other byte', () => {
  expect(applyChange('Calm. Calm again.', replace('Calm', 'Wary'))).toBe('Wary. Calm again.');
  expect(applyChange('A\r\nCalm.\r\n', replace('Calm.', 'Wary.'))).toBe('A\r\nWary.\r\n');
});

test('the quoted passage is trimmed before matching; the text around it is kept', () => {
  expect(applyChange('Calm. Kind.', replace('  Calm.\n', '  Wary. '))).toBe('Wary. Kind.');
});

test('replace and remove with a passage that is not there cannot be applied', () => {
  expect(applyChange('Calm.', replace('Angry.', 'Wary.'))).toBeNull();
  expect(applyChange('Calm.', remove('Angry.'))).toBeNull();
  expect(applicable('Calm.', remove('Calm.'))).toBe(true);
});

test('replace with a blank new text, with old equal to new, or with a blank old cannot be applied', () => {
  expect(applyChange('Calm.', replace('Calm.', ' '))).toBeNull();
  expect(applyChange('Calm.', replace('Calm.', ' Calm. '))).toBeNull();
  expect(applyChange('Calm.', replace('  ', 'Wary.'))).toBeNull();
  expect(applyChange('Calm.', remove(' '))).toBeNull();
});

test('remove leaves no double space and no stray space at an end', () => {
  expect(applyChange('Tall. Scarred. Quiet.', remove('Scarred.'))).toBe('Tall. Quiet.');
  expect(applyChange('Tall. Scarred.', remove('Scarred.'))).toBe('Tall.');
  expect(applyChange('Scarred. Tall.', remove('Scarred.'))).toBe('Tall.');
});

test('remove of a whole line leaves no empty line and no bare list marker', () => {
  expect(applyChange('- tall\n- scarred\n- quiet', remove('scarred'))).toBe('- tall\n- quiet');
  expect(applyChange('- tall\n- scarred\n- quiet', remove('- scarred'))).toBe('- tall\n- quiet');
  expect(applyChange('- tall\n- scarred', remove('- scarred'))).toBe('- tall');
  expect(applyChange('Tall.\nScarred.\nQuiet.', remove('Scarred.'))).toBe('Tall.\nQuiet.');
  expect(applyChange('Tall.\r\nScarred.\r\nQuiet.', remove('Scarred.'))).toBe('Tall.\r\nQuiet.');
  expect(applyChange('Tall.\r\nScarred.', remove('Scarred.'))).toBe('Tall.');
  expect(applyChange('Scarred.', remove('Scarred.'))).toBe('');
});

test('remove inside a line keeps the rest of the line', () => {
  expect(applyChange('- tall, scarred, quiet', remove('scarred, '))).toBe('- tall, quiet');
});

test('with a filler, a passage quoted with the filled name maps back to the raw text', () => {
  const raw = '{{char}} is calm. {{char}} trusts {{user}}.';
  expect(applyChange(raw, replace('Mara trusts Bert.', 'Mara trusts no one.'), fill)).toBe('{{char}} is calm. Mara trusts no one.');
  expect(applyChange(raw, replace('Mara is calm.', 'Mara is wary.'), fill)).toBe('Mara is wary. {{char}} trusts {{user}}.');
});

test('with a filler, a placeholder outside the passage stays untouched', () => {
  expect(applyChange('{{char}} is calm and kind.', replace('calm', 'wary'), fill)).toBe('{{char}} is wary and kind.');
  expect(applyChange('{{user}} knows {{char}} is calm.', remove('is calm.'), fill)).toBe('{{user}} knows {{char}}');
});

test('with a filler, a placeholder inside the replaced passage is replaced by the literal new text', () => {
  expect(applyChange('Calm, so {{char}} waits.', replace('so Mara waits', 'so Mara runs'), fill)).toBe('Calm, so Mara runs.');
  expect(applyChange('Calm, so {{char}} waits.', remove(', so Mara waits'), fill)).toBe('Calm.');
});

test('placeholders are matched in every spelling the filler knows', () => {
  expect(applyChange('<BOT> sings; {{USER}} listens.', replace('Mara sings', 'Mara hums'), fill)).toBe('Mara hums; {{USER}} listens.');
});

test('the raw text is tried first, so a literal placeholder in the quote matches as it is', () => {
  expect(applyChange('{{char}} is calm.', replace('{{char}} is calm.', 'Mara is wary.'), fill)).toBe('Mara is wary.');
});

test('a quote that starts or ends inside a filled name cannot be mapped and is not applied', () => {
  expect(applyChange('{{char}} is calm.', replace('ara is calm', 'x'), fill)).toBeNull();
  expect(applyChange('{{char}} is calm.', replace('Mar', 'x'), fill)).toBeNull();
  expect(applicable('{{char}} is calm.', remove('Mar'), fill)).toBe(false);
});

test('a later occurrence that maps is taken when the first one falls inside a placeholder', () => {
  // "Mara" at the start is the filled {{char}}, which is fine; "ra" inside it is not; the plain "ra" later is the match
  expect(applyChange('{{char}} sees a rat.', replace('ra', 'ca'), fill)).toBe('{{char}} sees a cat.');
});

test('without a filler a filled quote is simply not found', () => {
  expect(applyChange('{{char}} is calm.', replace('Mara is calm.', 'x'))).toBeNull();
});

test('a filler that changes nothing behaves like no filler', () => {
  expect(applyChange('Calm.', replace('Calm.', 'Wary.'), (t) => t)).toBe('Wary.');
  expect(applyChange('Calm.', replace('Angry.', 'Wary.'), (t) => t)).toBeNull();
});

test('remove of a whole paragraph leaves no stray blank line at either end or in the middle', () => {
  expect(applyChange('P1\n\nP2', remove('P2'))).toBe('P1');
  expect(applyChange('P1\n\nP2', remove('P1'))).toBe('P2');
  expect(applyChange('P1\n\nP2\n', remove('P2'))).toBe('P1\n');
  expect(applyChange('P1\n\nP2\n\nP3', remove('P2'))).toBe('P1\n\nP3');
  expect(applyChange('P1\r\n\r\nP2', remove('P2'))).toBe('P1');
  expect(applyChange('P1\r\n\r\nP2', remove('P1'))).toBe('P2');
  expect(applyChange('P1\r\n\r\nP2\r\n\r\nP3', remove('P2'))).toBe('P1\r\n\r\nP3');
  // a line in a block of lines still goes alone
  expect(applyChange('A\nB\n\nC', remove('B'))).toBe('A\n\nC');
});
