import { afterEach, beforeEach, expect, test } from 'bun:test';
import { highlight, type Mark } from '#lib/client/highlight';
import { startDom, stopDom } from './dom';

beforeEach(() => startDom());
afterEach(async () => {
  await stopDom();
});

/**
 * A rendered paragraph in the page.
 * @param html the paragraph's HTML
 */
function mount(html: string): HTMLElement {
  document.body.innerHTML = `<div id="p">${html}</div>`;
  return document.querySelector('#p') as HTMLElement;
}

/**
 * A mark for a finding.
 * @param id finding id
 * @param quote the quoted words
 * @param extra other fields to set
 */
const mark = (id: number, quote: string, extra: Partial<Mark> = {}): Mark => ({ id, n: id, quote, category: 'count', active: false, ...extra });

/** The wrappers in a node, as [finding id, text]. */
const wrapped = (node: HTMLElement) => [...node.querySelectorAll('mark.finding')].map((m) => [(m as HTMLElement).dataset.finding, m.textContent]);

test('wraps a plain quote in a numbered mark of its category', () => {
  const node = mount('<p>All three of them were watching him now.</p>');
  let located: number[] = [];
  highlight(node, { marks: [mark(7, 'three of them', { n: 2, category: 'voice' })], onlocated: (ids) => (located = ids) });
  const m = node.querySelector('mark')!;
  expect(m.className).toBe('finding cat-voice');
  expect(m.dataset.finding).toBe('7');
  expect(m.dataset.n).toBe('2');
  expect(m.textContent).toBe('three of them');
  expect(node.textContent).toBe('All three of them were watching him now.');
  expect(located).toEqual([7]);
});

test('a quote crossing an inline element is wrapped text node by text node', () => {
  const node = mount('<p>He said <em>nothing at all</em> to them.</p>');
  highlight(node, { marks: [mark(1, 'said nothing at all to')] });
  expect(wrapped(node)).toEqual([
    ['1', 'said '],
    ['1', 'nothing at all'],
    ['1', ' to'],
  ]);
  expect(node.querySelector('em')!.textContent).toBe('nothing at all');
  // the number shows once, after the last piece
  expect([...node.querySelectorAll('mark')].map((m) => m.hasAttribute('data-end'))).toEqual([false, false, true]);
  expect(node.textContent).toBe('He said nothing at all to them.');
});

test('curly and straight quote marks match each other', () => {
  const node = mount('<p>\u201cOkay, guys, chill,\u201d Ewan said. It\u2019s late.</p>');
  let located: number[] = [];
  highlight(node, { marks: [mark(3, '"Okay, guys, chill," Ewan said. It\'s')], onlocated: (ids) => (located = ids) });
  expect(located).toEqual([3]);
  // as on the server, the quote's outer quote marks are not part of the match
  expect(wrapped(node)).toEqual([['3', 'Okay, guys, chill,\u201d Ewan said. It\u2019s']]);
});

test('two marks in one paragraph, the active one flagged', () => {
  const node = mount('<p>Two men came up the stair. All three of them waited.</p>');
  let located: number[] = [];
  highlight(node, { marks: [mark(1, 'Two men'), mark(2, 'three of them', { active: true })], onlocated: (ids) => (located = ids) });
  expect(wrapped(node)).toEqual([
    ['1', 'Two men'],
    ['2', 'three of them'],
  ]);
  expect(node.querySelector('[data-finding="2"]')!.classList.contains('active')).toBe(true);
  expect(node.querySelector('[data-finding="1"]')!.classList.contains('active')).toBe(false);
  expect(located.sort()).toEqual([1, 2]);
});

test('a quote that is not found is not reported and leaves the paragraph as it was', () => {
  const html = '<p>On the shelf the oil can stood <strong>full</strong>.</p>';
  const node = mount(html);
  let located: number[] | null = null;
  highlight(node, { marks: [mark(4, 'the oil can was half empty')], onlocated: (ids) => (located = ids) });
  expect(located!).toEqual([]);
  expect(node.innerHTML).toBe(html);
});

test('update with fewer marks removes the old wrappers', () => {
  const html = '<p>Two men came up the stair. All <em>three</em> of them waited.</p>';
  const node = mount(html);
  const action = highlight(node, { marks: [mark(1, 'Two men'), mark(2, 'three of them')] });
  expect(wrapped(node).length).toBe(3);
  let located: number[] = [];
  action.update({ marks: [mark(1, 'Two men')], onlocated: (ids) => (located = ids) });
  expect(wrapped(node)).toEqual([['1', 'Two men']]);
  expect(located).toEqual([1]);
  action.update({ marks: [] });
  expect(node.innerHTML).toBe(html);
});

test('a click on a mark picks its finding', () => {
  const node = mount('<p>All three of them were watching.</p>');
  const picked: number[] = [];
  const action = highlight(node, { marks: [mark(9, 'three of them')], onpick: (id) => picked.push(id) });
  (node.querySelector('mark') as HTMLElement).click();
  (node.querySelector('p') as HTMLElement).click();
  expect(picked).toEqual([9]);
  action.destroy();
  expect(node.querySelector('mark')).toBeNull();
});
