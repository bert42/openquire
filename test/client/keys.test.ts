import { afterEach, beforeEach, expect, test } from 'bun:test';
import { modEnter } from '#lib/client/keys';
import { startDom, stopDom } from './dom';

beforeEach(() => startDom());
afterEach(async () => {
  await stopDom();
});

/** Presses a key on an element, with modifiers; returns the event. */
function key(el: Element, k: string, mods: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean } = {}): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods });
  el.dispatchEvent(e);
  return e;
}

test('Cmd+Enter and Ctrl+Enter run the action; plain Enter types a newline', () => {
  document.body.innerHTML = '<textarea id="t"></textarea>';
  const t = document.querySelector('#t')!;
  let runs = 0;
  modEnter(t as HTMLElement, () => runs++);
  const plain = key(t, 'Enter');
  expect(runs).toBe(0);
  expect(plain.defaultPrevented).toBe(false);
  const e = key(t, 'Enter', { metaKey: true });
  expect(runs).toBe(1);
  expect(e.defaultPrevented).toBe(true);
  key(t, 'Enter', { ctrlKey: true });
  expect(runs).toBe(2);
  key(t, 'a', { ctrlKey: true });
  expect(runs).toBe(2);
});

test('the action can be swapped by update and removed by destroy', () => {
  document.body.innerHTML = '<textarea id="t"></textarea>';
  const t = document.querySelector('#t')!;
  const seen: string[] = [];
  const action = modEnter(t as HTMLElement, () => seen.push('first'));
  action.update?.(() => seen.push('second'));
  key(t, 'Enter', { metaKey: true });
  action.destroy?.();
  key(t, 'Enter', { metaKey: true });
  expect(seen).toEqual(['second']);
});
