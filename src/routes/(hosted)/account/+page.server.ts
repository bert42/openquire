import { fail, redirect, type Cookies } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { deleteAccount, endAllSessions, endSession, hostedOr404, SESSION_COOKIE, sessionCookie, WRONG_ADDRESS_TEXT, type Hosted } from '#lib/server/hosted/index';

/**
 * The account page (hosted mode only; 404 in local mode): the signed-in address, whether the account is suspended and
 * the operator's contact address (null when not set).
 */
export const load: PageServerLoad = ({ locals }) => {
  const h = hostedOr404();
  if (!locals.account) redirect(303, '/signin');
  return { email: locals.account.email, suspended: locals.account.suspended, contact: h.config.hosted!.contact };
};

/**
 * Removes the session cookie from this browser.
 * @param h the hosted state (for the cookie's attributes)
 * @param cookies the request's cookies
 */
function dropCookie(h: Hosted, cookies: Cookies): void {
  const { maxAge: _kept, ...attributes } = sessionCookie(h.config);
  cookies.delete(SESSION_COOKIE, attributes);
}

/** Shown on the account page when the deletion itself failed; the account stays signed in. */
const DELETE_FAILED_TEXT = 'Your account could not be deleted just now. Try again later.';

export const actions: Actions = {
  /** Ends this browser's session and goes to the sign-in page. */
  signout: ({ cookies }) => {
    const h = hostedOr404();
    const token = cookies.get(SESSION_COOKIE);
    if (token) endSession(h.accounts, token);
    dropCookie(h, cookies);
    redirect(303, '/signin');
  },
  /** Ends every session of the account, on every device, and goes to the sign-in page. */
  everywhere: ({ cookies, locals }) => {
    const h = hostedOr404();
    if (locals.account) endAllSessions(h.accounts, locals.account.id);
    dropCookie(h, cookies);
    redirect(303, '/signin');
  },
  /**
   * Deletes the account and everything in it for good, when the typed text is the account's address (trimmed,
   * lower-cased); then drops the cookie and goes to /signin?deleted=1. A wrong address deletes nothing. A suspended
   * account cannot delete itself (the request path refuses it before this). A deletion that fails keeps the account
   * signed in and says to try later.
   */
  delete: async ({ cookies, locals, request }) => {
    const h = hostedOr404();
    if (!locals.account) redirect(303, '/signin');
    if (locals.account.suspended) return fail(403, { deleteError: 'This account is suspended.' });
    const form = await request.formData().catch(() => new FormData());
    const typed = String(form.get('email') ?? '');
    if (typed.trim().toLowerCase() !== locals.account.email) return fail(400, { deleteError: WRONG_ADDRESS_TEXT });
    try {
      deleteAccount(h, locals.account.id, 'self-delete');
    } catch (e) {
      console.error(e);
      return fail(500, { deleteError: DELETE_FAILED_TEXT });
    }
    dropCookie(h, cookies);
    redirect(303, '/signin?deleted=1');
  },
};
