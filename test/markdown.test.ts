import { expect, test } from 'bun:test';
import { renderMarkdown } from '../src/lib/server/markdown';

test('renders emphasis and headings', () => {
  const out = renderMarkdown('# T\n\n*a*');
  expect(out).toContain('<em>a</em>');
  expect(out).toContain('<h1');
});
test('escapes raw html', () => {
  const out = renderMarkdown('hi <script>alert(1)</script> <img src=x onerror=alert(1)>');
  expect(out).not.toContain('<script');
  expect(out).not.toContain('<img');
  expect(out).toContain('&lt;script&gt;');
});
test('escapes block-level html', () => {
  const out = renderMarkdown('<div onclick="x()">hi</div>');
  expect(out).not.toContain('<div');
  expect(out).toContain('&lt;div');
});

test('unsafe link and image urls are rendered as plain text', () => {
  const a = renderMarkdown('[x](javascript:alert(1))');
  expect(a).not.toContain('href');
  expect(a).toContain('x');
  const b = renderMarkdown('[x](  JaVaScRiPt:alert(1))');
  expect(b.toLowerCase()).not.toContain('javascript:alert');
  const c = renderMarkdown('![pic](data:text/html;base64,AAAA)');
  expect(c).not.toContain('src=');
  expect(c).not.toContain('<img');
  expect(renderMarkdown('[x](vbscript:y)')).not.toContain('href');
});
test('safe link urls are kept', () => {
  for (const u of ['https://a.example/x', 'http://a.example', 'mailto:a@b.example', '#top', '/rel', 'rel/path', '../up']) {
    expect(renderMarkdown('[x](' + u + ')')).toContain('href="' + u + '"');
  }
  expect(renderMarkdown('![p](https://a.example/p.png)')).toContain('src="https://a.example/p.png"');
});
