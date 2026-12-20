import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { ActionResult, SubmitFunction } from '$app/forms';
import { createRefusals, showNotice, submitting, SUBMIT_CANCELLED } from '#lib/client/results.svelte';
import { onToast, type Toast } from '#lib/client/toast';
import { findingScope, refusalIn, suggestionScope, type NotesScope, type ReviewScope } from '#lib/results/scopes';

/** A refused action's result. */
const refused = (data: Record<string, unknown>): ActionResult => ({ type: 'failure', status: 409, data, location: '/review/1' });
/** A successful action's result. */
const succeeded = (data: Record<string, unknown> = {}): ActionResult => ({ type: 'success', status: 200, data, location: '/review/1' });

let toasts: Toast[] = [];
let off: () => void = () => {};
beforeEach(() => {
  toasts = [];
  off = onToast((t) => toasts.push(t));
});
afterEach(() => off());

/** What the update() a SubmitFunction's callback was given was called with, in order. */
type Calls = { update: unknown[]; order: string[] };

/**
 * Runs a SubmitFunction as use:enhance would: the submit, then its callback with the result.
 * @param submit the function under test
 * @param result the action's result
 * @returns what update() received, the order of the steps, and whether the post was cancelled
 */
async function run(submit: SubmitFunction, result: ActionResult, calls: Calls = { update: [], order: [] }): Promise<Calls & { cancelled: boolean }> {
  let cancelled = false;
  const input = {
    action: new URL('http://x/?/a'),
    formData: new FormData(),
    formElement: new EventTarget() as HTMLFormElement,
    controller: new AbortController(),
    submitter: null,
    cancel: () => void (cancelled = true),
  } as unknown as Parameters<SubmitFunction>[0];
  const back = await submit(input);
  if (typeof back === 'function') {
    await back({
      result,
      formData: input.formData,
      formElement: input.formElement,
      action: input.action,
      update: async (opts?: unknown) => {
        calls.update.push(opts);
        calls.order.push('update');
      },
    } as Parameters<Exclude<Awaited<ReturnType<SubmitFunction>>, void>>[0]);
  }
  return { ...calls, cancelled };
}

describe('createRefusals', () => {
  test('a refusal is kept for its scope only, and survives until the next result', () => {
    const r = createRefusals<ReviewScope>();
    r.note(refused({ error: 'The editor is still reading.', link: { href: '/x', label: 'open' }, scope: 'bar' }));
    expect(r.for('bar')).toEqual({ error: 'The editor is still reading.', link: { href: '/x', label: 'open' }, scope: 'bar' });
    expect(r.for('rewrite')).toBeNull();
    expect(r.current?.scope).toBe('bar');
    // reading again changes nothing: it stays until a result replaces it
    expect(r.for('bar')?.error).toBe('The editor is still reading.');
    r.note(refused({ error: 'This rewrite is gone; reload the page', scope: 'rewrite' }));
    expect(r.for('bar')).toBeNull();
    expect(r.for('rewrite')?.error).toBe('This rewrite is gone; reload the page');
  });

  test('a success, a redirect or an error clears the refusal', () => {
    const r = createRefusals<ReviewScope>();
    for (const next of [succeeded(), { type: 'redirect', status: 303, location: '/x' } as ActionResult, ({ type: 'error', error: new Error('x') }) as unknown as ActionResult]) {
      r.note(refused({ error: 'No', scope: 'history' }));
      r.note(next);
      expect(r.current).toBeNull();
      expect(r.for('history')).toBeNull();
    }
  });

  test('a parameterised scope finds its own card only', () => {
    const r = createRefusals<ReviewScope>();
    r.note(refused({ error: 'This finding is gone; reload the page', scope: findingScope(12) }));
    expect(r.for(findingScope(12))?.error).toBe('This finding is gone; reload the page');
    expect(r.for(findingScope(1))).toBeNull();
    expect(r.for('bar')).toBeNull();
  });

  test('a failure that is not a refusal (no text or no scope) is not kept', () => {
    const r = createRefusals<ReviewScope>();
    r.note(refused({ error: 'No scope' }));
    expect(r.current).toBeNull();
    r.note(refused({ scope: 'bar' }));
    expect(r.current).toBeNull();
  });

  test('set keeps a refusal decided in the browser; null clears it', () => {
    const r = createRefusals<ReviewScope>();
    r.set({ error: 'A planned chapter has text that could not be saved. Fix that first.', scope: 'bar' });
    expect(r.for('bar')?.error).toBe('A planned chapter has text that could not be saved. Fix that first.');
    r.set(null);
    expect(r.current).toBeNull();
  });

  test('note can be handed on without its object', () => {
    const r = createRefusals<ReviewScope>();
    const { note } = r;
    note(refused({ error: 'No', scope: 'history' }));
    expect(r.for('history')?.error).toBe('No');
  });

  test('submit notes the result before applying it, keeping typed values', async () => {
    const r = createRefusals<ReviewScope>();
    const calls = await run(r.submit(), refused({ error: 'No', scope: 'bar' }));
    expect(r.for('bar')?.error).toBe('No');
    expect(calls.update).toEqual([{ reset: false }]);
    await run(r.submit(), succeeded());
    expect(r.current).toBeNull();
  });

  test('wrong scopes do not compile', () => {
    const r = createRefusals<ReviewScope>();
    // @ts-expect-error not a scope of the review screen
    r.for('cards');
    // @ts-expect-error a parameterised scope of another page
    r.for(suggestionScope(3));
    // @ts-expect-error spelled wrong
    r.for('bra');
    // @ts-expect-error refusalIn needs the page's scope type named
    refusalIn(null, 'bar');
    // @ts-expect-error a scope the named page does not have
    refusalIn<NotesScope>(null, 'bar');
    expect(true).toBe(true);
  });
});

describe('refusalIn', () => {
  test('finds an applied refusal of its scope, with the values sent back', () => {
    const form = { error: 'Name is required', scope: 'picker', name: 'Mara' };
    expect(refusalIn<'picker' | 'pov', { name: string }>(form, 'picker')?.name).toBe('Mara');
    expect(refusalIn<'picker' | 'pov'>(form, 'pov')).toBeNull();
    expect(refusalIn<NotesScope>({ ok: true, scope: 'cards' }, 'cards')).toBeNull();
    expect(refusalIn<NotesScope>(null, 'cards')).toBeNull();
    expect(refusalIn<NotesScope>({ error: 'Gone', scope: suggestionScope(4) }, suggestionScope(4))?.error).toBe('Gone');
  });
});

describe('submitting', () => {
  test('by default it applies the result without a reset and shows a success notice', async () => {
    const calls = await run(submitting(), succeeded({ notice: { message: 'Saved to idea pad', category: 'success' } }));
    expect(calls.update).toEqual([{ reset: false }]);
    expect(toasts).toEqual([{ message: 'Saved to idea pad', category: 'success' }]);
  });

  test('reset and stay pass through; stay keeps only a refusal on this page', async () => {
    expect((await run(submitting({ reset: true, stay: true }), refused({ error: 'No', scope: 'draft' }))).update).toEqual([{ reset: true, navigate: false }]);
    expect((await run(submitting({ reset: true, stay: true }), succeeded())).update).toEqual([{ reset: true }]);
    expect((await run(submitting({ reset: true }), succeeded())).update).toEqual([{ reset: true }]);
  });

  test('a started run is followed before the page is re-read; onResult comes before, after after the update', async () => {
    const calls: Calls = { update: [], order: [] };
    await run(
      submitting({ follow: (id) => calls.order.push(`follow ${id}`), onResult: () => calls.order.push('onResult'), after: () => calls.order.push('after') }),
      succeeded({ generationId: 7 }),
      calls,
    );
    expect(calls.order).toEqual(['follow 7', 'onResult', 'update', 'after']);
    const none: Calls = { update: [], order: [] };
    await run(submitting({ follow: (id) => none.order.push(`follow ${id}`) }), refused({ error: 'No', scope: 'bar' }), none);
    expect(none.order).toEqual(['update']);
  });

  test('before runs first; answering false cancels the post', async () => {
    const order: string[] = [];
    const ok = await run(submitting({ before: async () => void order.push('before') }), succeeded());
    expect(order).toEqual(['before']);
    expect(ok.cancelled).toBe(false);
    expect(ok.update).toHaveLength(1);
    // the form hears that its post was cancelled, so the button that sent it stops waiting
    let heard = 0;
    const listening: Parameters<SubmitFunction>[0] = { formElement: new EventTarget() } as unknown as Parameters<SubmitFunction>[0];
    listening.formElement.addEventListener(SUBMIT_CANCELLED, () => heard++);
    await submitting({ before: () => false })({ ...listening, cancel: () => {} } as Parameters<SubmitFunction>[0]);
    expect(heard).toBe(1);
    const stopped = await run(submitting({ before: () => false }), succeeded());
    expect(stopped.cancelled).toBe(true);
    expect(stopped.update).toEqual([]);
  });

  test('a refusal shows no notice', async () => {
    await run(submitting(), refused({ error: 'No', scope: 'bar', notice: { message: 'never', category: 'success' } }));
    expect(toasts).toEqual([]);
  });
});

describe('showNotice', () => {
  test('one answer shows its notice once, however many readers hand it in', () => {
    const answer = { ok: true, notice: { message: 'Connection deleted', category: 'success' } };
    showNotice(answer); // the page
    showNotice(answer); // the button that sent the form
    expect(toasts).toEqual([{ message: 'Connection deleted', category: 'success' }]);
    // the next answer with the same text is a new notice
    showNotice({ ok: true, notice: { message: 'Connection deleted', category: 'success' } });
    expect(toasts).toHaveLength(2);
  });

  test('a notice after the page was re-read through submitting is not shown again by the button', async () => {
    const data = { ok: true, notice: { message: 'Added to the plan', category: 'success' } };
    await run(submitting(), succeeded(data));
    showNotice(data);
    expect(toasts.map((t) => t.message)).toEqual(['Added to the plan']);
  });

  test('anything without a well-formed notice shows nothing', () => {
    for (const v of [null, undefined, 'x', {}, { notice: null }, { notice: { message: 'x' } }, { notice: { message: 1, category: 'success' } }, { notice: { message: 'x', category: 'loud' } }, { toast: { message: 'x', category: 'success' } }]) showNotice(v);
    expect(toasts).toEqual([]);
  });
});
