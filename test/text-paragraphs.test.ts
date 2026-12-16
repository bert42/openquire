import { describe, expect, test } from 'bun:test';
import { joinText, splitText } from '#lib/text/paragraphs';

describe('splitText / joinText', () => {
  test.each([
    '',
    'a',
    '\n\na\n\n\n\nb\n',
    'a\r\n\r\nb',
    '\r\n\r\na\r\nb\r\n\r\n\r\nc\r\n',
    '# Title',
    'a\n \t\nb',
    '  \n',
    'a\n  ',
    'a  \n\nb\t\n\n\n\nc   ',
    '  indented\nline',
  ])('round trips %j', (t) => {
    expect(joinText(splitText(t))).toBe(t);
  });

  test('numbers blocks from 1', () => {
    expect(splitText('a\n\nb').paragraphs.map((p) => p.n)).toEqual([1, 2]);
  });

  test('blank lines of spaces and tabs separate blocks; soft breaks do not', () => {
    const s = splitText('a\nb\n \t\nc');
    expect(s.paragraphs.map((p) => p.text)).toEqual(['a\nb', 'c']);
    expect(s.paragraphs[0]?.gap).toBe('\n \t\n');
  });

  test('lead and trailing gap are kept apart from the text', () => {
    const s = splitText('\n\na\n\n\n\nb\n');
    expect(s.lead).toBe('\n\n');
    expect(s.paragraphs.map((p) => p.text)).toEqual(['a', 'b']);
    expect(s.paragraphs[1]?.gap).toBe('\n');
  });

  test('CRLF line ends between blocks stay in the gap; soft breaks stay in the text', () => {
    const s = splitText('a\r\nb\r\n\r\nc');
    expect(s.paragraphs.map((p) => p.text)).toEqual(['a\r\nb', 'c']);
    expect(s.paragraphs[0]?.gap).toBe('\r\n\r\n');
  });
});
