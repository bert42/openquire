import { expect, test } from 'bun:test';
import { ACCEPT_CONFIRM, INCOMPLETE_CONFIRM, UNCHECKED_NOTE, draftAcceptConfirm } from '../../src/lib/client/confirm-texts';

test('the workbench Accept says first when the editor has not read the draft', () => {
  expect(UNCHECKED_NOTE).toBe('The editor has not read this draft.');
  expect(draftAcceptConfirm({ incomplete: false, checked: true })).toBe(ACCEPT_CONFIRM);
  expect(draftAcceptConfirm({ incomplete: true, checked: true })).toBe(INCOMPLETE_CONFIRM);
  expect(draftAcceptConfirm({ incomplete: false, checked: false })).toBe(`The editor has not read this draft. ${ACCEPT_CONFIRM}`);
  expect(draftAcceptConfirm({ incomplete: true, checked: false })).toBe(`The editor has not read this draft. ${INCOMPLETE_CONFIRM}`);
});
