import { expect, test } from 'bun:test';
import { castLine } from '../src/lib/text/cast-line';

test('the story card names up to three of the cast, then how many more', () => {
  expect(castLine([])).toBe('no cast yet');
  expect(castLine(['Mara Quill'])).toBe('with Mara Quill');
  expect(castLine(['Mara Quill', 'Ewan Hale'])).toBe('with Mara Quill, Ewan Hale');
  expect(castLine(['A', 'B', 'C'])).toBe('with A, B, C');
  expect(castLine(['A', 'B', 'C', 'D', 'E'])).toBe('with A, B, C +2');
});
