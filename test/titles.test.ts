import { expect, test } from 'bun:test';
import { extractTitle, setTitle, stripLeadingHeading } from '../src/lib/text/titles';

test.each([
  ['# Chapter Three · The Price of Reaching\n\nText', 'Chapter Three · The Price of Reaching'],
  ['# The Lighthouse Ledger — Chapter One\n\nx', 'The Lighthouse Ledger — Chapter One'],
  ['\n\n## Interlude ##\nx', 'Interlude'],
  ['Just prose with no heading.', null],
  ['a\nb\nc\nd\ne\n# Late heading', null],
])('extractTitle %#', (body, t) => expect(extractTitle(body)).toBe(t));

test('stripLeadingHeading', () => expect(stripLeadingHeading('# T\n\n\nBody')).toBe('Body'));
test('stripLeadingHeading leaves headingless text alone', () => expect(stripLeadingHeading('Body')).toBe('Body'));

test.each([
  ['# Chapter 1 - Low Tide\n\nText', 'Low Tide', '# Low Tide\n\nText'],
  ['Intro\n\n## Old ##\nText', '  New\n title ', 'Intro\n\n## New title\nText'],
  ['Just prose.', 'Low Tide', '# Low Tide\n\nJust prose.'],
  ['\n\nJust prose.', 'Low Tide', '# Low Tide\n\nJust prose.'],
  ['', 'Low Tide', '# Low Tide\n'],
  ['# Low Tide\n\nText', '   ', 'Text'],
  ['Just prose.', '', 'Just prose.'],
])('setTitle %#', (body, title, out) => expect(setTitle(body, title)).toBe(out));

test('setTitle then extractTitle gives the title back', () => expect(extractTitle(setTitle('Text', 'Low Tide'))).toBe('Low Tide'));
