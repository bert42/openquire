import { redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { clientAddress, endSession, finishSignIn, hostedOr404, linkState, SESSION_COOKIE, sessionCookie } from '#lib/server/hosted/index';

/**
 * A mailed sign-in link (hosted mode only; 404 in local mode). Opening it only shows which address it signs into and a
 * button: mail scanners that open links must not use it up, so the GET only reads the link (read-only). An unknown,
 * used or expired link shows the expired sentence instead.
 */
export const load: PageServerLoad = ({ params, locals }) => {
  const h = hostedOr404();
  const link = linkState(h.accounts, params.token);
  const email = link?.email ?? null;
  return { email, switchFrom: email && locals.account && locals.account.email !== email ? locals.account.email : null };
};

export const actions: Actions = {
  /**
   * Uses the link: starts a session (making the account the first time) and goes to the Stories page. A session this
   * browser already had is ended first. An unknown, used or expired link goes to the sign-in page with the expired
   * sentence; one new account too many for the visitor's network today goes there with that sentence, and the link
   * stays unused.
   */
  default: ({ params, cookies, request, getClientAddress }) => {
    const h = hostedOr404();
    const address = clientAddress(request.headers.get('x-forwarded-for'), getClientAddress(), h.config.hosted!.trustedHops);
    const done = finishSignIn({ accounts: h.accounts }, params.token, address);
    if (!done.ok) redirect(303, done.reason === 'expired' ? '/signin?expired=1' : '/signin?new-accounts=1');
    const old = cookies.get(SESSION_COOKIE);
    if (old) endSession(h.accounts, old);
    cookies.set(SESSION_COOKIE, done.session, sessionCookie(h.config));
    redirect(303, '/');
  },
};
