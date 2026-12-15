import { expect, test } from 'bun:test';
import { parseStored, relativeTime } from '../src/lib/time';

const now = new Date('2026-12-11T12:00:00Z');

test('parseStored reads SQLite UTC timestamps and ISO strings; junk is null', () => {
  expect(parseStored('2026-12-11 10:00:00')?.toISOString()).toBe('2026-12-11T10:00:00.000Z');
  expect(parseStored('2026-12-11T10:00:00+01:00')?.toISOString()).toBe('2026-12-11T09:00:00.000Z');
  expect(parseStored('nonsense')).toBeNull();
});

test('relativeTime words', () => {
  expect(relativeTime('2026-12-11 11:59:30', now)).toBe('just now');
  expect(relativeTime('2026-12-11 11:55:00', now)).toBe('5 min ago');
  expect(relativeTime('2026-12-11 09:00:00', now)).toBe('3 h ago');
  expect(relativeTime('2026-12-10 09:00:00', now)).toBe('yesterday');
  expect(relativeTime('2026-12-07 12:00:00', now)).toBe('4 days ago');
  expect(relativeTime('2026-10-01 12:00:00', now)).toBe('2026-10-01');
  expect(relativeTime('nonsense', now)).toBe('nonsense');
});
