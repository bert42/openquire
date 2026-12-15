import { expect, test } from 'bun:test';
import { applicable, applyChange, headings, type Change } from '../src/lib/server/notes/apply';

const change = (op: Change['op'], section: string, old: string, next: string): Change => ({ op, section, old, next });

const CAPS = 'SETTING\n\n- the lighthouse stands at the causeway end\n- the lamp is lit\n- the ledger is kept\n\nPEOPLE\n\n- Mara: the keeper\n- the keeper is gone\n- the tide is high\n';

test('headings reads the caps shape, hashes, bold names and colon lines in order', () => {
  expect(headings(CAPS)).toEqual(['SETTING', 'PEOPLE']);
  expect(headings('## People\n\n- Mara\n\n**Places**:\n- the tower\n\nThings to do:\n- write\n')).toEqual(['## People', '**Places**:', 'Things to do:']);
  expect(headings('Just prose here.\n\nMore prose.')).toEqual([]);
  expect(headings('')).toEqual([]);
});

test('add under a caps heading goes after its last line, with the section list marker', () => {
  expect(applyChange(CAPS, change('add', 'SETTING', '', 'The tide turns at six.'))).toBe(
    'SETTING\n\n- the lighthouse stands at the causeway end\n- the lamp is lit\n- the ledger is kept\n- The tide turns at six.\n\nPEOPLE\n\n- Mara: the keeper\n- the keeper is gone\n- the tide is high\n',
  );
  expect(applyChange(CAPS, change('add', 'setting', '', 'The tide turns at six.'))).toContain('- The tide turns at six.');
});

test('a quoted line that occurs twice is changed only in the named section (Review Focus 1)', () => {
  const notes = '## People\n- Mara\n\n## Places\n- Mara\n';
  expect(applyChange(notes, change('replace', 'Places', 'Mara', 'Mara Quill'))).toBe('## People\n- Mara\n\n## Places\n- Mara Quill\n');
  expect(applyChange(notes, change('remove', 'People', 'Mara', ''))).toBe('## People\n\n## Places\n- Mara\n');
  // no section: the first occurrence
  expect(applyChange(notes, change('replace', '', 'Mara', 'Mara Quill'))).toBe('## People\n- Mara Quill\n\n## Places\n- Mara\n');
});

test('replace keeps the old line indentation, list marker and trailing carriage return', () => {
  expect(applyChange('## Items\n  - a long rope\n', change('replace', '', 'a long rope', 'a coil of rope'))).toBe('## Items\n  - a coil of rope\n');
  expect(applyChange('## Items\n  - a long rope\n', change('replace', '', 'a long rope', '- a coil of rope'))).toBe('## Items\n  - a coil of rope\n');
  expect(applyChange('## Items\n1. first\n', change('replace', '', 'first', 'second'))).toBe('## Items\n1. second\n');
});

test('inner runs of spaces and case do not hide a line; the new line is written as given', () => {
  expect(applyChange('## People\n- Mara   keeps  the ledger.\n', change('replace', '', '- Mara keeps the ledger.', 'Mara keeps the log.'))).toBe(
    '## People\n- Mara keeps the log.\n',
  );
  expect(applyChange('## People\n- Mara\n', change('replace', '', 'mara', 'Mara Quill'))).toBeNull();
});

test('untouched lines come back byte for byte, CRLF included', () => {
  const notes = 'SETTING\r\n\r\n- one\r\n- two\r\n';
  expect(applyChange(notes, change('replace', 'SETTING', 'one', 'ONE'))).toBe('SETTING\r\n\r\n- ONE\r\n- two\r\n');
  const odd = '  first stays\n\n## People\n- Mara\r\n- second stays  \n';
  expect(applyChange(odd, change('replace', 'People', 'Mara', 'Mara Quill'))).toBe('  first stays\n\n## People\n- Mara Quill\r\n- second stays  \n');
});

test('remove deletes the line and one of two blank lines left in a row', () => {
  expect(applyChange('## People\n\n- Mara\n- Keeper\n', change('remove', '', 'Mara', ''))).toBe('## People\n\n- Keeper\n');
  expect(applyChange('## People\n\n- Mara\n\n- Keeper\n', change('remove', '', 'Mara', ''))).toBe('## People\n\n- Keeper\n');
  expect(applyChange('## People\n- Mara\n', change('remove', '', 'missing', ''))).toBeNull();
});

test('add into empty notes makes a hashes section and a dash line (Review Focus 3)', () => {
  expect(applyChange('', change('add', 'Setting', '', 'The lamp burns.'))).toBe('## Setting\n- The lamp burns.');
  expect(applyChange('', change('add', '', '', 'The lamp burns.'))).toBe('The lamp burns.');
});

test('a missing section is added at the end in the notes heading style, after a blank line', () => {
  const notes = '## People\n\n- Mara\n';
  expect(applyChange(notes, change('add', 'Setting', '', 'The lamp burns.'))).toBe('## People\n\n- Mara\n\n## Setting\n\n- The lamp burns.');
  expect(applyChange('**People**\n\n- Mara\n', change('add', 'Setting', '', 'The lamp burns.'))).toBe('**People**\n\n- Mara\n\n**Setting**\n\n- The lamp burns.');
  expect(applyChange('People:\n\n- Mara\n', change('add', 'Setting', '', 'The lamp burns.'))).toBe('People:\n\n- Mara\n\nSetting:\n\n- The lamp burns.');
  expect(applyChange('PEOPLE\n\n- Mara\n', change('add', 'Setting', '', 'The lamp burns.'))).toBe('PEOPLE\n\n- Mara\n\nSetting\n\n- The lamp burns.');
});

test('add under the last section puts the line before the file trailing blank lines', () => {
  expect(applyChange('## People\n\n- Mara\n\n\n', change('add', 'People', '', 'The lamp burns.'))).toBe('## People\n\n- Mara\n- The lamp burns.\n\n\n');
});

test('a heading name may match one heading by its prefix', () => {
  const notes = '## Mara Quill\n\n- keeper\n\n## Places\n\n- the tower\n';
  expect(applyChange(notes, change('add', 'Mara', '', 'writes the ledger'))).toBe('## Mara Quill\n\n- keeper\n- writes the ledger\n\n## Places\n\n- the tower\n');
});

test('two headings that start with the name are no match: the add makes a new section', () => {
  const notes = '## Mara Quill\n\n- keeper\n\n## Mara Vale\n\n- keeper\n';
  expect(applyChange(notes, change('add', 'Mara', '', 'writes the ledger'))).toBe(
    '## Mara Quill\n\n- keeper\n\n## Mara Vale\n\n- keeper\n\n## Mara\n\n- writes the ledger',
  );
  expect(applyChange(notes, change('replace', 'Mara', 'keeper', 'writer'))).toBe('## Mara Quill\n\n- writer\n\n## Mara Vale\n\n- keeper\n');
});

test('an exact heading wins over the other headings that start with it', () => {
  const notes = '## Mara\n\n- keeper\n\n## Mara Vale\n\n- keeper\n';
  expect(applyChange(notes, change('add', 'Mara', '', 'writes the ledger'))).toBe('## Mara\n\n- keeper\n- writes the ledger\n\n## Mara Vale\n\n- keeper\n');
});

test('add at the end of the notes without a section keeps their bytes and adds one newline', () => {
  expect(applyChange('Notes here.\n', change('add', '', '', 'Extra.'))).toBe('Notes here.\nExtra.');
  expect(applyChange('Notes here.', change('add', '', '', 'Extra.'))).toBe('Notes here.\nExtra.');
  expect(applyChange('', change('add', '', '', 'Extra.'))).toBe('Extra.');
});

test('blank new lines and blank old lines cannot be applied', () => {
  expect(applicable('## People\n- Mara\n', change('add', 'People', '', '   '))).toBe(false);
  expect(applicable('## People\n- Mara\n', change('replace', 'People', 'Mara', ''))).toBe(false);
  expect(applicable('## People\n- Mara\n', change('remove', 'People', '', ''))).toBe(false);
  expect(applicable('## People\n- Mara\n', change('replace', 'People', 'Mara', 'Mara Quill'))).toBe(true);
});
