import { expect, test } from 'bun:test';
import { extractTitle, stripLeadingHeading } from '../src/lib/server/titles';

test.each([
  ['# Chapter Three · The Price of Reaching\n\nText', 'Chapter Three · The Price of Reaching'],
  ['# The Lighthouse Ledger — Chapter One\n\nx', 'The Lighthouse Ledger — Chapter One'],
  ['\n\n## Interlude ##\nx', 'Interlude'],
  ['Just prose with no heading.', null],
  ['a\nb\nc\nd\ne\n# Late heading', null],
])('extractTitle %#', (body, t) => expect(extractTitle(body)).toBe(t));

test('stripLeadingHeading', () => expect(stripLeadingHeading('# T\n\n\nBody')).toBe('Body'));
test('stripLeadingHeading leaves headingless text alone', () => expect(stripLeadingHeading('Body')).toBe('Body'));
