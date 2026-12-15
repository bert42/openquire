import { afterEach, beforeEach, expect, test } from 'bun:test';
import { htmlToMarkdown, markdownCopy, selectionIn } from '#lib/client/markdown-copy';
import { startDom, stopDom } from './dom';

const $ = (sel: string) => document.querySelector(sel) as HTMLElement;
let destroyers: (() => void)[] = [];

beforeEach(() => startDom());
afterEach(async () => {
  for (const d of destroyers) d();
  destroyers = [];
  await stopDom();
});

/** The Markdown of an HTML snippet, through htmlToMarkdown. */
function md(html: string): string {
  const t = document.createElement('template');
  t.innerHTML = html;
  return htmlToMarkdown(t.content);
}

/** Puts html in the page and attaches markdownCopy to every [data-md-area] in it. */
function mount(html: string): void {
  document.body.innerHTML = html;
  for (const area of document.querySelectorAll<HTMLElement>('[data-md-area]')) {
    const action = markdownCopy(area);
    destroyers.push(() => action?.destroy?.());
  }
}

test('paragraphs are separated by blank lines', () => {
  expect(md('<p>One</p>\n<p>Two</p>')).toBe('One\n\nTwo');
});

test('unordered, ordered (with start) and nested lists', () => {
  expect(md('<ul><li>a</li><li>b</li></ul>')).toBe('- a\n- b');
  expect(md('<ol><li>a</li><li>b</li></ol>')).toBe('1. a\n2. b');
  expect(md('<ol start="3"><li>a</li><li>b</li></ol>')).toBe('3. a\n4. b');
  expect(md('<ul>\n<li>a\n<ul>\n<li>b\n<ul><li>c</li></ul></li>\n</ul></li>\n<li>d</li>\n</ul>')).toBe('- a\n  - b\n    - c\n- d');
  expect(md('<ol><li><p>loose</p></li><li><p>items</p></li></ol>')).toBe('1. loose\n2. items');
  // a fragment that starts inside a list item has no list around it
  expect(md('<li>orphan</li>')).toBe('- orphan');
});

test('headings, emphasis, code, links, quotes, breaks and rules', () => {
  expect(md('<h1>A</h1><h3>B</h3><h6>C</h6>')).toBe('# A\n\n### B\n\n###### C');
  expect(md('<p><strong>b</strong> <b>c</b> <em>d</em> <i>e</i> <code>f</code></p>')).toBe('**b** **c** *d* *e* `f`');
  expect(md('<p><a href="https://x.test/a">text</a></p>')).toBe('[text](https://x.test/a)');
  expect(md('<blockquote><p>one</p><p>two</p></blockquote>')).toBe('> one\n>\n> two');
  expect(md('<p>a<br>b</p>')).toBe('a\nb');
  expect(md('<p>a</p><hr><p>b</p>')).toBe('a\n\n* * *\n\nb');
  expect(md('<p>plain <span>span</span> text</p>')).toBe('plain span text');
  expect(md('<p>x</p>\n\n\n\n<p>y</p>')).toBe('x\n\ny');
});

test('literal markdown characters in text are escaped', () => {
  expect(md('<p>a * b _c_ `d` [e] f\\g</p>')).toBe('a \\* b \\_c\\_ \\`d\\` \\[e\\] f\\\\g');
  expect(md('<p># not a heading</p>')).toBe('\\# not a heading');
  expect(md('<p>- not a list</p>')).toBe('\\- not a list');
  expect(md('<p>+ not a list</p>')).toBe('\\+ not a list');
  expect(md('<p>&gt; not a quote</p>')).toBe('\\> not a quote');
  expect(md('<p>x<br># y</p>')).toBe('x\n\\# y');
  expect(md('<p>a - b # c &gt; d</p>')).toBe('a - b # c > d');
  expect(md('<p><em># x</em></p>')).toContain('\\# x');
});

test('"1." at line start is escaped but "in 1999." mid-line is not', () => {
  expect(md('<p>1. not a list</p>')).toBe('1\\. not a list');
  expect(md('<p>It was in 1999. Then</p>')).toBe('It was in 1999. Then');
  expect(md('<p>in 1999. later</p>')).toBe('in 1999. later');
  expect(md('<ol><li>1. inner</li></ol>')).toBe('1. 1\\. inner');
});

test('code is never escaped', () => {
  expect(md('<p><code>a_b * [c]</code></p>')).toBe('`a_b * [c]`');
  expect(md('<pre><code># x\n- y_z\n1. w</code></pre>')).toBe('```\n# x\n- y_z\n1. w\n```');
});

test('inline code with a backtick gets a longer delimiter', () => {
  expect(md('<p><code>a`b</code></p>')).toBe('``a`b``');
  expect(md('<p><code>`x</code></p>')).toBe('`` `x ``');
});

test('fenced code keeps its language and uses a longer fence around backticks', () => {
  expect(md('<pre><code class="language-ts">let a = 1;</code></pre>')).toBe('```ts\nlet a = 1;\n```');
  expect(md('<pre><code>a\n```\nb</code></pre>')).toBe('````\na\n```\nb\n````');
});

test('tables become GFM pipe tables', () => {
  const html = '<table><thead><tr><th>Name</th><th>Note</th></tr></thead><tbody><tr><td><strong>a</strong></td><td>x | y</td></tr><tr><td>b</td><td><code>c</code></td></tr></tbody></table>';
  expect(md(html)).toBe('| Name | Note |\n| --- | --- |\n| **a** | x \\| y |\n| b | `c` |');
  expect(md('<p>before</p>' + html + '<p>after</p>')).toBe('before\n\n| Name | Note |\n| --- | --- |\n| **a** | x \\| y |\n| b | `c` |\n\nafter');
});

test('a table round trips through the markdown it produces', () => {
  const out = md('<table><tr><th>H1</th><th>H2</th></tr><tr><td>1</td><td><em>two</em></td></tr></table>');
  expect(out).toBe('| H1 | H2 |\n| --- | --- |\n| 1 | *two* |');
  const rows = out.split('\n').map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
  expect(rows).toEqual([['H1', 'H2'], ['---', '---'], ['1', '*two*']]);
});

test('strikethrough, images and task list checkboxes', () => {
  expect(md('<p>a <del>gone</del> <s>too</s></p>')).toBe('a ~~gone~~ ~~too~~');
  expect(md('<p><img src="https://x.test/a.png" alt="pic"></p>')).toBe('![pic](https://x.test/a.png)');
  expect(md('<ul><li><input type="checkbox" checked disabled> done</li><li><input type="checkbox" disabled> todo</li></ul>')).toBe('- [x] done\n- [ ] todo');
});

const ANSWER = `
  <article id="answer">
    <div class="answer-text" data-md-area>
      <h2 id="h">Options</h2>
      <ul><li id="i1">the inn burns</li><li id="i2">the guard looks away</li></ul>
    </div>
  </article>
  <p id="outside">outside text</p>`;

/** Selects from the start of one node's text to the end of another's. */
function select(from: string, to: string): void {
  const r = document.createRange();
  r.setStart($(from).firstChild!, 0);
  r.setEnd($(to).firstChild!, $(to).textContent!.length);
  const s = window.getSelection()!;
  s.removeAllRanges();
  s.addRange(r);
}

/** A copy event with a recording clipboardData. */
function copyEvent() {
  const data: Record<string, string> = {};
  const e = new Event('copy', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'clipboardData', { value: { setData: (t: string, v: string) => (data[t] = v) } });
  return { e, data };
}

test('copy inside a rendered area puts the markdown in text/plain and the html in text/html', () => {
  mount(ANSWER);
  select('#i1', '#i2');
  const { e, data } = copyEvent();
  document.dispatchEvent(e);
  expect(e.defaultPrevented).toBe(true);
  expect(data['text/plain']).toBe('- the inn burns\n- the guard looks away');
  expect(data['text/html']).toContain('<li');
  expect(data['text/html']).toContain('the guard looks away');
});

test('copy that leaves the area keeps the browser default', () => {
  mount(ANSWER);
  select('#i1', '#outside');
  const a = copyEvent();
  document.dispatchEvent(a.e);
  expect(a.e.defaultPrevented).toBe(false);
  expect(a.data).toEqual({});
  window.getSelection()!.removeAllRanges();
  const b = copyEvent();
  document.dispatchEvent(b.e);
  expect(b.e.defaultPrevented).toBe(false);
});

test('copy also works in a draft read view and a chapter read view', () => {
  mount('<article class="draft-prose" data-md-area><ul><li id="d">draft item</li></ul></article><article class="chapter-text" data-md-area><p id="c">chapter <em>text</em></p></article>');
  const ul = document.createRange();
  ul.selectNodeContents($('.draft-prose ul'));
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(ul);
  const a = copyEvent();
  document.dispatchEvent(a.e);
  expect(a.data['text/plain']).toBe('- draft item');
  const r = document.createRange();
  r.selectNodeContents($('#c'));
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(r);
  const b = copyEvent();
  document.dispatchEvent(b.e);
  expect(b.data['text/plain']).toBe('chapter *text*');
});

test('save selection to pad takes the markdown of a selection inside the answer, and nothing from outside it', () => {
  mount(ANSWER);
  select('#i1', '#i2');
  expect(selectionIn($('#answer'))?.markdown).toBe('- the inn burns\n- the guard looks away');
  select('#i1', '#outside');
  expect(selectionIn($('#answer'))).toBeNull();
  window.getSelection()!.removeAllRanges();
  expect(selectionIn($('#answer'))).toBeNull();
});
