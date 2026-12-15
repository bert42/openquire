import { expect, test } from 'bun:test';
import { UserError } from '../src/lib/server/errors';
import { autosaveResponse, failure } from '../src/lib/server/respond';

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
