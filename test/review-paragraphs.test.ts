import { describe, expect, test } from 'bun:test';
import {
  MARK_CLOSE,
  MARK_OPEN,
  joinText,
  locateQuote,
  markRun,
  numbered,
  replaceQuote,
  replaceRun,
  runText,
  splitText,
} from '#lib/server/review/paragraphs';

describe('splitText / joinText', () => {
  test.each(['', 'a', '\n\na\n\n\n\nb\n', 'a\r\n\r\nb', '# Title', 'a\n \t\nb', '  \n', 'a\n  ', '  indented\nline'])(
    'round trips %j',
    (t) => {
      expect(joinText(splitText(t))).toBe(t);
    },
  );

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
});

describe('runs', () => {
  test('runText keeps inner gaps only', () => {
    expect(runText('a\n\n\nb\n\nc', 1, 2)).toBe('a\n\n\nb');
  });
  test('replaceRun keeps outer gaps and trims the replacement', () => {
    expect(replaceRun('a\n\nb\n\n\nc', 2, 2, 'x\n\ny')).toBe('a\n\nx\n\ny\n\n\nc');
    expect(replaceRun('a\n\nb\n\nc', 1, 2, 'z')).toBe('z\n\nc');
    expect(replaceRun('a\n\nb', 2, 2, '\n y \n')).toBe('a\n\ny');
  });
  test('numbered normalises gaps', () => {
    expect(numbered('a\n\n\nb')).toBe('[1] a\n\n[2] b');
  });
  test('markRun puts marker lines around the run', () => {
    expect(MARK_OPEN).toBe('<<<REWRITE');
    expect(MARK_CLOSE).toBe('REWRITE>>>');
    expect(markRun('a\n\nb\n\nc', 2, 2)).toBe('a\n\n<<<REWRITE\nb\nREWRITE>>>\n\nc');
  });
  test('out-of-range runs throw', () => {
    expect(() => runText('a', 1, 2)).toThrow(RangeError);
    expect(() => replaceRun('a', 0, 1, 'x')).toThrow(RangeError);
  });
});

describe('locateQuote', () => {
  const text = 'The lighthouse stood alone.\n\nShe said "hello" twice.\n\nIt was late.';
  const cut = (l: ReturnType<typeof locateQuote>) => (l ? text.slice(l.start, l.end) : null);

  test('exact match in the stated paragraph', () => {
    const l = locateQuote(text, 2, 'said "hello"');
    expect(l?.paragraph).toBe(2);
    expect(cut(l)).toBe('said "hello"');
  });
  test('wrong paragraph number finds it elsewhere', () => {
    const l = locateQuote(text, 1, 'It was late');
    expect(l?.paragraph).toBe(3);
    expect(cut(l)).toBe('It was late');
  });
  test('nearest paragraph wins', () => {
    const t = 'x dup\n\ny\n\nz\n\nw dup';
    expect(locateQuote(t, 3, 'dup')?.paragraph).toBe(4);
  });
  test('curly quotes in the text match straight in the quote', () => {
    const t = 'He said \u201chello\u201d and it\u2019s fine.';
    const l = locateQuote(t, 1, 'said "hello" and it\'s');
    expect(l && t.slice(l.start, l.end)).toBe('said \u201chello\u201d and it\u2019s');
  });
  test('quote spanning a soft line break', () => {
    const t = 'one two\nthree four';
    const l = locateQuote(t, 1, 'two three');
    expect(l && t.slice(l.start, l.end)).toBe('two\nthree');
  });
  test('quote missing emphasis marks', () => {
    const t = 'It was *very* late and _quite_ dark.';
    const l = locateQuote(t, 1, 'was very late and quite dark');
    expect(l && t.slice(l.start, l.end)).toBe('was *very* late and _quite_ dark');
  });
  test('surrounding quote marks of the quote are dropped', () => {
    expect(cut(locateQuote(text, 1, '\u201cThe lighthouse stood alone.\u201d'))).toBe('The lighthouse stood alone.');
  });
  test('first occurrence inside the paragraph', () => {
    const t = 'ab ab ab';
    expect(locateQuote(t, 1, 'ab')).toEqual({ paragraph: 1, start: 0, end: 2 });
  });
  test('offsets are in the whole text', () => {
    expect(locateQuote(text, 3, 'late')).toEqual({ paragraph: 3, start: text.length - 5, end: text.length - 1 });
  });
  test('not found and empty quotes give null', () => {
    expect(locateQuote(text, 1, 'dragon')).toBeNull();
    expect(locateQuote(text, 1, '')).toBeNull();
    expect(locateQuote(text, 1, ' \n\t ')).toBeNull();
    expect(locateQuote(text, 1, '"" ')).toBeNull();
  });
});

describe('replaceQuote', () => {
  test('changes only the located span', () => {
    const t = 'a one\n\nb *two* c\n\nd';
    expect(replaceQuote(t, 2, 'two c', 'TWO!')).toBe('a one\n\nb TWO!\n\nd');
  });
  test('null when not located', () => {
    expect(replaceQuote('abc', 1, 'zzz', 'x')).toBeNull();
  });
});
