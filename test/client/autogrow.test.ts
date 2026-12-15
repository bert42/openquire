import { afterEach, beforeEach, expect, test } from 'bun:test';
import { autogrow } from '#lib/client/autogrow';
import { startDom, stopDom } from './dom';

beforeEach(() => startDom());
afterEach(async () => {
  await stopDom();
});

/** A textarea in the page, with its autogrow action attached. */
function mount(text: string, max?: number): { ta: HTMLTextAreaElement; destroy(): void } {
  document.body.innerHTML = '<textarea id="t"></textarea>';
  const ta = document.querySelector('#t') as HTMLTextAreaElement;
  ta.value = text;
  const action = autogrow(ta, max);
  return { ta, destroy: () => action?.destroy?.() };
}

/** Fires the input event a keystroke would. */
const type = (ta: HTMLTextAreaElement) => ta.dispatchEvent(new Event('input', { bubbles: true }));

test('autogrow sets the height to the content, capped at 60vh', () => {
  const { ta } = mount('short');
  let content = 120;
  Object.defineProperty(ta, 'scrollHeight', { configurable: true, get: () => content });
  type(ta);
  expect(ta.style.height).toBe('120px');
  expect(ta.style.overflowY).toBe('hidden');
  content = 5000;
  type(ta);
  expect(ta.style.height).toBe(`${Math.round(window.innerHeight * 0.6)}px`);
  expect(ta.style.overflowY).toBe('auto');
});

test('the cap can be another share of the viewport', () => {
  const { ta } = mount('short', 0.3);
  Object.defineProperty(ta, 'scrollHeight', { configurable: true, get: () => 5000 });
  type(ta);
  expect(ta.style.height).toBe(`${Math.round(window.innerHeight * 0.3)}px`);
});

test('the textarea is fitted once when the action starts', () => {
  document.body.innerHTML = '<textarea id="t">loaded text</textarea>';
  const ta = document.querySelector('#t') as HTMLTextAreaElement;
  Object.defineProperty(ta, 'scrollHeight', { configurable: true, get: () => 90 });
  autogrow(ta);
  expect(ta.style.height).toBe('90px');
});

test('after destroy, typing no longer resizes', () => {
  const { ta, destroy } = mount('short');
  let content = 120;
  Object.defineProperty(ta, 'scrollHeight', { configurable: true, get: () => content });
  type(ta);
  destroy();
  content = 300;
  type(ta);
  expect(ta.style.height).toBe('120px');
});

test('autogrow on a capped, overflowing textarea keeps its scroll position and never collapses it', () => {
  const { ta } = mount('long');
  const max = Math.round(window.innerHeight * 0.6);
  // A long chapter: content far taller than the cap, box already at the cap and scrolled to the caret.
  Object.defineProperty(ta, 'scrollHeight', { configurable: true, get: () => 5820 });
  Object.defineProperty(ta, 'clientHeight', { configurable: true, get: () => max });
  let st = 1671;
  const heights: string[] = [];
  Object.defineProperty(ta, 'scrollTop', { configurable: true, get: () => st, set: (v: number) => { st = v; } });
  // happy-dom's style is a Proxy; swap in a plain object that behaves like a browser (collapsing drops the inner scroll).
  let h = max + 'px';
  const style = { overflowY: '', get height() { return h; }, set height(v: string) { heights.push(v); h = v; if (v === 'auto') st = 0; } };
  Object.defineProperty(ta, 'style', { configurable: true, get: () => style });
  type(ta);
  expect(heights).not.toContain('auto');
  expect(st).toBe(1671);
});

test('autogrow restores the inner scroll position even when it has to re-measure', () => {
  const { ta } = mount('short');
  Object.defineProperty(ta, 'scrollHeight', { configurable: true, get: () => 120 });
  Object.defineProperty(ta, 'clientHeight', { configurable: true, get: () => 100 });
  let st = 20;
  Object.defineProperty(ta, 'scrollTop', { configurable: true, get: () => st, set: (v: number) => { st = v; } });
  let h = '100px';
  const style = { overflowY: '', get height() { return h; }, set height(v: string) { h = v; if (v === 'auto') st = 0; } };
  Object.defineProperty(ta, 'style', { configurable: true, get: () => style });
  type(ta);
  expect(h).toBe('120px');
  expect(st).toBe(20);
});

test('re-measuring keeps the page scroll position and the caret', () => {
  const { ta } = mount('some text here');
  Object.defineProperty(ta, 'scrollHeight', { configurable: true, get: () => 120 });
  ta.setSelectionRange(4, 4);
  let pageY = 300;
  const jumps: number[] = [];
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => pageY });
  window.scrollTo = ((x: number, y: number) => {
    jumps.push(y);
    pageY = y;
  }) as typeof window.scrollTo;
  let h = '100px';
  // Collapsing the box to measure it shortens the page, and the browser scrolls the page up.
  const style = { overflowY: '', get height() { return h; }, set height(v: string) { h = v; if (v === 'auto') pageY = 120; } };
  Object.defineProperty(ta, 'style', { configurable: true, get: () => style });
  type(ta);
  expect(pageY).toBe(300);
  expect(jumps).toEqual([300]);
  expect(ta.selectionStart).toBe(4);
});
