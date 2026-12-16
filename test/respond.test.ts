import { expect, test } from 'bun:test';
import { UserError } from '../src/lib/server/errors';
import { autosaveResponse, failure, noticed, refuser } from '../src/lib/server/respond';
import { findingScope, type ReviewScope } from '../src/lib/results/scopes';

/** An autosave post with a form body. */
const post = (body: string | URLSearchParams) =>
  new Request('http://127.0.0.1:4399/api/x/1/autosave', { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } });

test('failure maps a user error to an action failure with its field and link', () => {
  const link = { href: '/x', label: 'open x' };
  const f = failure(new UserError('Nope', 400, { field: 'name', link }));
  expect(f.status).toBe(400);
  expect(f.data).toEqual({ error: 'Nope', field: 'name', link });
  expect(failure(new UserError('Gone', 404)).data).toEqual({ error: 'Gone' });
});

test('failure passes the refusal code through', () => {
  const f = failure(new UserError('The chapter was changed since this rework started.', 409, { code: 'chapter-changed' }));
  expect(f.data).toEqual({ error: 'The chapter was changed since this rework started.', code: 'chapter-changed' });
});

test("a page's refuse tags the refusal with its scope and the values sent back", () => {
  const refuse = refuser<ReviewScope>();
  const f = refuse(new UserError('Choose at least one paragraph to rewrite.', 400), 'rewrite', { from: 2, to: 3 });
  expect(f.status).toBe(400);
  expect(f.data).toEqual({ error: 'Choose at least one paragraph to rewrite.', scope: 'rewrite', from: 2, to: 3 });
  expect(refuse(new UserError('This finding is gone; reload the page', 409), findingScope(4)).data).toEqual({ error: 'This finding is gone; reload the page', scope: 'finding-4' });
  const boom = new Error('boom');
  expect(() => refuse(boom, 'bar')).toThrow(boom);
});

test("a page's refuse takes only the page's scopes", () => {
  const refuse = refuser<ReviewScope>();
  const e = new UserError('No', 400);
  // @ts-expect-error a scope of the suggestions screen
  refuse(e, 'cards');
  // @ts-expect-error spelled wrong
  refuse(e, 'bra');
  // @ts-expect-error not a scope of any page
  refuser<'nowhere'>();
  expect(refuse(e, 'history').data.scope).toBe('history');
});

test('noticed answers ok with the notice under the one key', () => {
  expect(noticed('Saved to idea pad', { scope: 'pad' as const })).toEqual({ ok: true, scope: 'pad', notice: { message: 'Saved to idea pad', category: 'success' } });
  expect(noticed('Revision restored')).toEqual({ ok: true, notice: { message: 'Revision restored', category: 'success' } });
  expect(noticed('Nothing was removed', {}, 'info').notice).toEqual({ message: 'Nothing was removed', category: 'info' });
});

test('failure rethrows what it cannot map', () => {
  const boom = new Error('boom');
  expect(() => failure(boom)).toThrow(boom);
});

test('autosaveResponse saves the posted field and answers 204', async () => {
  const saved: [string, string][] = [];
  const res = await autosaveResponse(post(new URLSearchParams({ field: 'notes', value: 'Two lines\nkept as typed ' })), async (f, v) => {
    saved.push([f, v]);
  });
  expect(res.status).toBe(204);
  expect(saved).toEqual([['notes', 'Two lines\nkept as typed ']]);
});

test('autosaveResponse answers a refusal with its status and plain-text message', async () => {
  const res = await autosaveResponse(post(new URLSearchParams({ field: 'question', value: 'x' })), async () => {
    throw new UserError('This chapter was already accepted; reload the page', 409);
  });
  expect(res.status).toBe(409);
  expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
  expect(await res.text()).toBe('This chapter was already accepted; reload the page');
});

test('autosaveResponse refuses a body without field and value, and saves nothing', async () => {
  let calls = 0;
  const save = async () => void calls++;
  for (const body of ['field=notes', 'value=x', '']) {
    const res = await autosaveResponse(post(body), save);
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('Nothing to save: the request has no field and value.');
  }
  expect(calls).toBe(0);
});

test('autosaveResponse rethrows unexpected errors', async () => {
  const boom = new Error('disk full');
  await expect(
    autosaveResponse(post('field=notes&value=x'), async () => {
      throw boom;
    }),
  ).rejects.toBe(boom);
});
