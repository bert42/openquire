import { describe, expect, test } from 'bun:test';
import type { ActionResult, SubmitFunction } from '$app/forms';
import { createGuideGate } from '#lib/client/guide-gate.svelte';

type Callback = Exclude<Awaited<ReturnType<SubmitFunction>>, void>;

/**
 * The input use:enhance hands a SubmitFunction, with a cancel that records itself.
 * @returns the input and a getter for whether it was cancelled
 */
function input(): { input: Parameters<SubmitFunction>[0]; cancelled: () => boolean } {
  let cancelled = false;
  const value = {
    action: new URL('http://x/?/a'),
    formData: new FormData(),
    formElement: {} as HTMLFormElement,
    controller: new AbortController(),
    submitter: null,
    cancel: () => void (cancelled = true),
  } as unknown as Parameters<SubmitFunction>[0];
  return { input: value, cancelled: () => cancelled };
}

/**
 * Runs a SubmitFunction's callback with a result, as use:enhance would.
 * @param back what the SubmitFunction returned
 * @param update the update() it is handed
 */
async function finish(back: unknown, update: () => Promise<void> = async () => {}): Promise<void> {
  const result: ActionResult = { type: 'success', status: 200, data: {}, location: '/stories/1' };
  await (back as Callback)({ result, update, formData: new FormData(), formElement: {} as HTMLFormElement, action: new URL('http://x/?/a') } as Parameters<Callback>[0]);
}

describe('createGuideGate', () => {
  test('one writer at a time; only the holder lets go', () => {
    const gate = createGuideGate();
    expect(gate.take('ideas')).toBe(true);
    expect(gate.holder).toBe('ideas');
    expect(gate.take('generate')).toBe(false);
    expect(gate.take('ideas')).toBe(false);
    gate.release('generate');
    expect(gate.holder).toBe('ideas');
    gate.release('ideas');
    expect(gate.holder).toBeNull();
    expect(gate.take('use')).toBe(true);
  });

  test('a guarded post holds the gate until its result is applied', async () => {
    const gate = createGuideGate();
    const seen: (string | null)[] = [];
    const guarded = gate.guard('use', async () => async ({ update }) => {
      seen.push(gate.holder);
      await update();
      seen.push(gate.holder);
    });
    const one = input();
    const back = await guarded(one.input);
    expect(gate.holder).toBe('use');
    // a second post meanwhile is cancelled and does not take the gate
    const two = input();
    await gate.guard('ideas', async () => {})(two.input);
    expect(two.cancelled()).toBe(true);
    expect(gate.holder).toBe('use');
    await finish(back);
    expect(seen).toEqual(['use', 'use']);
    expect(gate.holder).toBeNull();
  });

  test('a post its own function cancels lets the gate go', async () => {
    const gate = createGuideGate();
    const one = input();
    await gate.guard('ideas', async ({ cancel }) => cancel())(one.input);
    expect(one.cancelled()).toBe(true);
    expect(gate.holder).toBeNull();
  });

  test('a function with no callback still holds the gate until the default update', async () => {
    const gate = createGuideGate();
    let updated = false;
    const back = await gate.guard('generate', async () => {})(input().input);
    expect(gate.holder).toBe('generate');
    await finish(back, async () => void (updated = true));
    expect(updated).toBe(true);
    expect(gate.holder).toBeNull();
  });

  test('a throw before the post or while applying lets the gate go', async () => {
    const gate = createGuideGate();
    await expect(gate.guard('ideas', async () => { throw new Error('no'); })(input().input)).rejects.toThrow('no');
    expect(gate.holder).toBeNull();
    const back = await gate.guard('ideas', async () => async () => { throw new Error('late'); })(input().input);
    await expect(finish(back)).rejects.toThrow('late');
    expect(gate.holder).toBeNull();
  });
});
