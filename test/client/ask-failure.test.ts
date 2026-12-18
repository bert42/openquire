import { expect, test } from 'bun:test';
import { askFailureText } from '#lib/client/ask-failure';

test('no failure: no sentence', () => {
  expect(askFailureText({ failure: null, prose: false, error: null })).toBeNull();
});

test('an unreadable reply, with and without prose', () => {
  expect(askFailureText({ failure: 'unreadable', prose: false, error: null })).toBe("The writer's reply could not be read as directions. Ask again.");
  expect(askFailureText({ failure: 'unreadable', prose: true, error: null })).toBe('The writer wrote text instead of directions. Ask again, or keep what it wrote as a draft.');
});

test('a cut reply', () => {
  expect(askFailureText({ failure: 'cut', prose: false, error: null })).toBe("The reply was cut off before it finished. Raise the writer's output limit, or ask for fewer chapters.");
});

test('an error: its own text, else a plain one', () => {
  expect(askFailureText({ failure: 'error', prose: false, error: 'The provider said no.' })).toBe('The provider said no.');
  expect(askFailureText({ failure: 'error', prose: false, error: null })).toBe('The ask failed.');
});
