import { expect, test } from 'bun:test';
import { nameKey } from '../src/lib/text/same-name';

test('a name key is trimmed, its inner spaces collapsed, and lower case', () => {
  expect(nameKey('  Mara   Quill ')).toBe('mara quill');
  expect(nameKey('MARA\tquill')).toBe('mara quill');
  expect(nameKey('')).toBe('');
  expect(nameKey(' mara  QUILL')).toBe(nameKey('Mara Quill'));
  expect(nameKey('Mara Quills')).not.toBe(nameKey('Mara Quill'));
  expect(nameKey('MaraQuill')).not.toBe(nameKey('Mara Quill'));
});
