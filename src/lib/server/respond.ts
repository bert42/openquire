import { fail, type ActionFailure } from '@sveltejs/kit';
import type { Notice, Noticed, Refusal, RefusalCode, Scope } from '#lib/results/scopes';
import { toUserError, UserError } from './errors';

/**
 * Turns an error thrown by the data facade into a form-action failure carrying the user-facing text (and the field or
 * link or code it comes with). Errors that are not user refusals are rethrown, so SvelteKit answers 500.
 * @param e anything thrown
 */
export function failure(e: unknown): ActionFailure<Omit<Refusal, 'scope'>> {
  const u = toUserError(e);
  if (!u) throw e;
  return fail(u.status, {
    error: u.message,
    ...(u.extra?.field ? { field: u.extra.field } : {}),
    ...(u.extra?.link ? { link: u.extra.link } : {}),
    ...(u.extra?.code ? { code: u.extra.code satisfies RefusalCode } : {}),
    ...(u.extra?.count !== undefined ? { count: u.extra.count } : {}),
  });
}

/**
 * The refuse function of one page: it turns a refusal into a failed action result tagged with the place on the page
 * that shows it (one of the page's scopes, declared in #lib/results/scopes), plus any extra values the page needs back
 * (typed values to keep, say). Errors that are not user refusals are rethrown, so SvelteKit answers 500. Each
 * +page.server.ts makes its own once: `const refuse = refuser<ReviewScope>();`, so a scope of another page, or one
 * spelled wrong, does not compile.
 */
export function refuser<S extends Scope>(): <T extends S, X extends object = {}>(e: unknown, scope: T, extra?: X) => ActionFailure<Refusal<T> & X> {
  return (e, scope, extra) => {
    const f = failure(e);
    return fail(f.status, { ...f.data, scope, ...(extra ?? ({} as NonNullable<typeof extra>)) });
  };
}

/**
 * A successful answer that shows a notice (a toast) on the page, with the answer's other values. The notice always
 * travels under the one key `notice`; the browser shows it once (#lib/client/results.svelte).
 * @param message the notice's text
 * @param extra the answer's other values (its scope, a new id)
 * @param category 'success' by default; 'info' for an answer that changed nothing
 */
export function noticed<X extends object = {}>(message: string, extra?: X, category: Notice['category'] = 'success'): Noticed & X {
  return { ok: true, ...(extra ?? ({} as X)), notice: { message, category } };
}

/**
 * Answers an autosave post (body `field=<name>&value=<text>`, plus any other fields the save reads from the form): 204
 * once save succeeds, or 200 with the JSON object save returns (the draft's new latest step, say); a user refusal
 * answers its status with the message as text/plain, which the field shows under itself. Other errors are rethrown (500).
 * @param request the incoming request
 * @param save stores the value of the named field; may answer an object for the field
 */
export async function autosaveResponse(request: Request, save: (field: string, value: string, form: FormData) => Promise<void | Record<string, unknown>>): Promise<Response> {
  try {
    const form = await request.formData().catch(() => null);
    const field = form?.get('field');
    const value = form?.get('value');
    if (typeof field !== 'string' || typeof value !== 'string') throw new UserError('Nothing to save: the request has no field and value.', 400);
    const answer = await save(field, value, form!);
    return answer ? Response.json(answer) : new Response(null, { status: 204 });
  } catch (e) {
    const u = toUserError(e);
    if (!u) throw e;
    return new Response(u.message, { status: u.status, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
}
