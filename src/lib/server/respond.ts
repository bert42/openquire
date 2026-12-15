import { fail, type ActionFailure } from '@sveltejs/kit';
import { toUserError, UserError, type UserErrorExtra } from './errors';

type UserErrorCode = NonNullable<UserErrorExtra['code']>;

/**
 * Turns an error thrown by the data facade into a form-action failure carrying the user-facing text (and the field or
 * link or code it comes with). Errors that are not user refusals are rethrown, so SvelteKit answers 500.
 * @param e anything thrown
 */
export function failure(e: unknown): ActionFailure<{ error: string; field?: string; link?: { href: string; label: string }; code?: UserErrorCode; count?: number }> {
  const u = toUserError(e);
  if (!u) throw e;
  return fail(u.status, {
    error: u.message,
    ...(u.extra?.field ? { field: u.extra.field } : {}),
    ...(u.extra?.link ? { link: u.extra.link } : {}),
    ...(u.extra?.code ? { code: u.extra.code } : {}),
    ...(u.extra?.count !== undefined ? { count: u.extra.count } : {}),
  });
}

/**
 * Turns a refusal into a failed action result tagged with the block of the page that shows it (`scope`), plus any
 * extra values the page needs back (typed values to keep, say). Errors that are not user refusals are rethrown.
 * @param e anything thrown by the data facade
 * @param scope the block the refusal belongs to
 * @param extra more values for the page
 */
export function refuse<S extends string, X extends object = {}>(
  e: unknown,
  scope: S,
  extra?: X,
): ActionFailure<{ error: string; field?: string; link?: { href: string; label: string }; code?: UserErrorCode; count?: number; scope: S } & X> {
  const f = failure(e);
  return fail(f.status, { ...f.data, scope, ...(extra ?? ({} as X)) });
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
