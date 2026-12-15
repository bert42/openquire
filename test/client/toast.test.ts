import { afterEach, beforeEach, expect, test } from 'bun:test';
import { onToast, takePending, toast, toastAfterReload, type Toast } from '#lib/client/toast';
import { startDom, stopDom } from './dom';

beforeEach(() => startDom());
afterEach(async () => {
  sessionStorage.clear();
  await stopDom();
});

test('toast reaches every subscriber until it unsubscribes', () => {
  const seen: Toast[] = [];
  const other: Toast[] = [];
  const off = onToast((t) => seen.push(t));
  const offOther = onToast((t) => other.push(t));
  toast({ message: 'Saved', category: 'success' });
  off();
  toast({ message: 'Later', category: 'info' });
  offOther();
  expect(seen).toEqual([{ message: 'Saved', category: 'success' }]);
  expect(other.map((t) => t.message)).toEqual(['Saved', 'Later']);
});

test('a toast sent before any subscriber is delivered when one subscribes', () => {
  toast({ message: 'Early', category: 'info' });
  const seen: Toast[] = [];
  const off = onToast((t) => seen.push(t));
  off();
  expect(seen).toEqual([{ message: 'Early', category: 'info' }]);
});

test('toastAfterReload is kept in sessionStorage and taken exactly once, in order', () => {
  toastAfterReload({ message: 'One', category: 'success' });
  toastAfterReload({ message: 'Two', category: 'error' });
  expect(sessionStorage.getItem('openquire:toasts')).not.toBeNull();
  expect(takePending()).toEqual([
    { message: 'One', category: 'success' },
    { message: 'Two', category: 'error' },
  ]);
  expect(takePending()).toEqual([]);
  expect(sessionStorage.getItem('openquire:toasts')).toBeNull();
});

test('takePending drops a corrupt entry and malformed items', () => {
  sessionStorage.setItem('openquire:toasts', '{nope');
  expect(takePending()).toEqual([]);
  sessionStorage.setItem('openquire:toasts', JSON.stringify([{ message: 'ok', category: 'info' }, { message: 5 }, null, { message: 'x', category: 'weird' }]));
  expect(takePending()).toEqual([{ message: 'ok', category: 'info' }]);
});

test('toastAfterReload shows the toast now when sessionStorage is unavailable', () => {
  const seen: Toast[] = [];
  const off = onToast((t) => seen.push(t));
  const original = Storage.prototype.setItem;
  Storage.prototype.setItem = () => {
    throw new Error('denied');
  };
  try {
    toastAfterReload({ message: 'Now', category: 'info' });
  } finally {
    Storage.prototype.setItem = original;
    off();
  }
  expect(seen).toEqual([{ message: 'Now', category: 'info' }]);
});
