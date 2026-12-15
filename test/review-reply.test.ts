import { expect, test } from 'bun:test';
import { parseFindings, type Category, type ParsedFinding } from '../src/lib/server/review/reply';

const one = { paragraph: 2, quote: 'two arms', category: 'count', title: 'Three arms', explanation: 'He had two arms in chapter 1.', patch: 'three arms' };
const parsed: ParsedFinding = { paragraph: 2, quote: 'two arms', category: 'count', confidence: 'sure', title: 'Three arms', explanation: 'He had two arms in chapter 1.', patch: 'three arms' };
const reply = (findings: unknown[]) => JSON.stringify({ findings });
/** The findings of a reply holding one finding with the given fields changed. */
const only = (over: Record<string, unknown>, count = 5) => parseFindings(reply([{ ...one, ...over }]), count).findings;

test('plain JSON', () => {
  expect(parseFindings(reply([one]), 5)).toEqual({ readable: true, findings: [parsed] });
});

test('JSON in a code fence', () => {
  expect(parseFindings('```json\n' + reply([one]) + '\n```', 5)).toEqual({ readable: true, findings: [parsed] });
});

test('JSON with prose around it', () => {
  expect(parseFindings('Here is what I found:\n' + reply([one]) + '\nHope that helps.', 5)).toEqual({ readable: true, findings: [parsed] });
});

test('a bare array of findings', () => {
  expect(parseFindings(JSON.stringify([one, { ...one, paragraph: 1 }]), 5)).toEqual({ readable: true, findings: [parsed, { ...parsed, paragraph: 1 }] });
});

test('an empty findings list is readable with none', () => {
  expect(parseFindings('{"findings":[]}', 5)).toEqual({ readable: true, findings: [] });
});

test('garbage is unreadable', () => {
  expect(parseFindings('I could not find anything wrong.', 5)).toEqual({ readable: false, findings: [] });
  expect(parseFindings('{"result": "fine"}', 5)).toEqual({ readable: false, findings: [] });
  expect(parseFindings('', 5)).toEqual({ readable: false, findings: [] });
});

test('truncated JSON is unreadable', () => {
  expect(parseFindings(reply([one, one]).slice(0, 120), 5)).toEqual({ readable: false, findings: [] });
});

test('a finding with blank title and explanation is dropped, one with either is kept', () => {
  expect(only({ title: ' ', explanation: '' })).toEqual([]);
  expect(only({ title: null, explanation: undefined })).toEqual([]);
  expect(only({ title: '', explanation: 'E' })).toHaveLength(1);
  expect(only({ title: 'T', explanation: '' })).toHaveLength(1);
});

test('a finding whose quote is not a string is dropped', () => {
  expect(only({ quote: 12 })).toEqual([]);
  expect(only({ quote: undefined })).toEqual([]);
  expect(parseFindings(reply(['text', null, one]), 5).findings).toEqual([parsed]);
});

test('an unknown category becomes other', () => {
  expect(only({ category: 'grammar' })[0]!.category).toBe('other');
  expect(only({ category: undefined })[0]!.category).toBe('other');
  for (const c of ['physical_state', 'count', 'voice', 'continuity', 'other'] as Category[]) expect(only({ category: c })[0]!.category).toBe(c);
});

test('a non-string or blank patch becomes null', () => {
  expect(only({ patch: 3 })[0]!.patch).toBeNull();
  expect(only({ patch: '  ' })[0]!.patch).toBeNull();
  expect(only({ patch: null })[0]!.patch).toBeNull();
  expect(only({ patch: undefined })[0]!.patch).toBeNull();
});

test('paragraph is coerced to a whole number and clamped into 1..count', () => {
  expect(only({ paragraph: '3' })[0]!.paragraph).toBe(3);
  expect(only({ paragraph: 2.7 })[0]!.paragraph).toBe(2);
  expect(only({ paragraph: 0 })[0]!.paragraph).toBe(1);
  expect(only({ paragraph: -4 })[0]!.paragraph).toBe(1);
  expect(only({ paragraph: 99 })[0]!.paragraph).toBe(5);
  expect(only({ paragraph: 'x' })[0]!.paragraph).toBe(1);
  expect(only({ paragraph: undefined }, 3)[0]!.paragraph).toBe(1);
});

test('at most 50 findings are kept', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ ...one, title: `F${i}` }));
  const r = parseFindings(reply(many), 5);
  expect(r.findings).toHaveLength(50);
  expect(r.findings.at(-1)!.title).toBe('F49');
});

test("confidence: 'possible' is kept, anything else is sure", () => {
  expect(only({ confidence: 'possible' })[0]!.confidence).toBe('possible');
  expect(only({ confidence: ' Possible ' })[0]!.confidence).toBe('possible');
  expect(only({ confidence: 'maybe' })[0]!.confidence).toBe('sure');
  expect(only({ confidence: 7 })[0]!.confidence).toBe('sure');
  expect(only({})[0]!.confidence).toBe('sure');
});
