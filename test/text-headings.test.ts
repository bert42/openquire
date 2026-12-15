import { expect, test } from 'bun:test';
import { headingLabel, noteHeadings } from '../src/lib/text/headings';

const CAPS = 'SETTING\n\n- the lighthouse stands at the causeway end\n- the lamp is lit\n- the ledger is kept\n\nPEOPLE\n\n- Mara: the keeper\n- the keeper is gone\n- the tide is high\n';

test('noteHeadings reads the caps shape, hashes, bold names and colon lines, with their line numbers', () => {
  expect(noteHeadings(CAPS)).toEqual([
    { text: 'SETTING', line: 0 },
    { text: 'PEOPLE', line: 6 },
  ]);
  expect(noteHeadings('## People\n\n- Mara\n\n**Places**:\n- the tower\n\nThings to do:\n- write\n')).toEqual([
    { text: '## People', line: 0 },
    { text: '**Places**:', line: 4 },
    { text: 'Things to do:', line: 7 },
  ]);
  expect(noteHeadings('Just prose here.\n\nMore prose.')).toEqual([]);
  expect(noteHeadings('')).toEqual([]);
});

test('noteHeadings keeps CRLF notes and a caps name over a blank line and bullets', () => {
  expect(noteHeadings('SETTING\r\n\r\n- one\r\n- two\r\n')).toEqual([{ text: 'SETTING', line: 0 }]);
  expect(noteHeadings('## People\r\n\r\n- Mara\r\n')).toEqual([{ text: '## People', line: 0 }]);
  expect(noteHeadings('A name\n\n- a bullet\n')).toEqual([{ text: 'A name', line: 0 }]);
  // indented, list and sentence-over-list lines are not headings
  expect(noteHeadings('  SETTING\n- a bullet\n\nA sentence.\n\n- another bullet\n')).toEqual([]);
});

test('headingLabel removes leading hashes, surrounding stars and a trailing colon', () => {
  expect(headingLabel('## People')).toBe('People');
  expect(headingLabel('### **The Keeper**:')).toBe('The Keeper');
  expect(headingLabel('**Places**:')).toBe('Places');
  expect(headingLabel('**Bold**')).toBe('Bold');
  expect(headingLabel('Things to do:')).toBe('Things to do');
  expect(headingLabel('SETTING')).toBe('SETTING');
  expect(headingLabel('  # X  ')).toBe('X');
  expect(headingLabel('## **X**:')).toBe('X');
});
