import { afterEach, beforeEach, expect, test } from 'bun:test';
import { applyMode, iconFor, labelFor, nextMode, storedMode } from '#lib/client/theme';
import { startDom, stopDom, systemPrefers } from './dom';

const dark = () => document.documentElement.classList.contains('dark');

beforeEach(() => startDom());
afterEach(async () => {
  localStorage.clear();
  await stopDom();
});

test('nextMode cycles light → dark → system → light', () => {
  expect(nextMode('light')).toBe('dark');
  expect(nextMode('dark')).toBe('system');
  expect(nextMode('system')).toBe('light');
});

test('labelFor names the current mode and what a click does', () => {
  expect(labelFor('light')).toBe('Theme: Light (click for Dark)');
  expect(labelFor('dark')).toBe('Theme: Dark (click for System)');
  expect(labelFor('system')).toBe('Theme: System (click for Light)');
});

test('iconFor gives each mode its glyph', () => {
  expect([iconFor('light'), iconFor('dark'), iconFor('system')]).toEqual(['☀', '☾', '◐']);
});

test('storedMode reads light and dark, anything else is system', () => {
  expect(storedMode()).toBe('system');
  localStorage.setItem('themeMode', 'dark');
  expect(storedMode()).toBe('dark');
  localStorage.setItem('themeMode', 'light');
  expect(storedMode()).toBe('light');
  localStorage.setItem('themeMode', 'sepia');
  expect(storedMode()).toBe('system');
});

test('applyMode stores light and dark and toggles the dark class', () => {
  systemPrefers(true);
  applyMode('light');
  expect(localStorage.getItem('themeMode')).toBe('light');
  expect(dark()).toBe(false);
  applyMode('dark');
  expect(localStorage.getItem('themeMode')).toBe('dark');
  expect(dark()).toBe(true);
});

test('applyMode system removes the stored key and follows the OS', () => {
  systemPrefers(true);
  localStorage.setItem('themeMode', 'light');
  applyMode('system');
  expect(localStorage.getItem('themeMode')).toBeNull();
  expect(dark()).toBe(true);
  systemPrefers(false);
  applyMode('system');
  expect(dark()).toBe(false);
});

test('a stored dark mode stays dark whatever the system says', () => {
  systemPrefers(false);
  applyMode('dark');
  expect(dark()).toBe(true);
});

test('applyMode still applies when storage is unavailable', () => {
  systemPrefers(false);
  const original = Storage.prototype.setItem;
  Storage.prototype.setItem = () => {
    throw new Error('quota');
  };
  try {
    applyMode('dark');
    expect(dark()).toBe(true);
  } finally {
    Storage.prototype.setItem = original;
  }
});
