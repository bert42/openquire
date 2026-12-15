import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { blogHasPosts, clientAddress, DELETED_TEXT, hostedOr404, REPOSITORY_URL, requestLink, TOO_MANY_NEW_ACCOUNTS } from '#lib/server/hosted/index';

/** The sign-in page (hosted mode only; 404 in local mode). A visitor who is already signed in goes on to the Stories page. */
export const load: PageServerLoad = ({ locals, url }) => {
  const h = hostedOr404();
  if (locals.account) redirect(303, '/');
  return {
    sitekey: h.config.hosted!.turnstile?.sitekey ?? null,
    expired: url.searchParams.has('expired'),
    newAccounts: url.searchParams.has('new-accounts') ? TOO_MANY_NEW_ACCOUNTS : null,
    deleted: url.searchParams.has('deleted') ? DELETED_TEXT : null,
    blog: blogHasPosts(h.config),
    contact: h.config.hosted!.contact,
    repository: REPOSITORY_URL,
  };
};

export const actions: Actions = {
  /** Mails a one-time sign-in link to the typed address, or answers the refusal with the typed address kept. */
  default: async ({ request, getClientAddress }) => {
    const h = hostedOr404();
    const form = await request.formData().catch(() => new FormData());
    const email = String(form.get('email') ?? '');
    const token = form.get('cf-turnstile-response');
    const address = clientAddress(request.headers.get('x-forwarded-for'), getClientAddress(), h.config.hosted!.trustedHops);
    const answer = await requestLink(
      { config: h.config, accounts: h.accounts },
      { email, address, turnstileToken: typeof token === 'string' && token !== '' ? token : null },
    );
    if (!answer.ok) return fail(400, { error: answer.error, email });
    return { sent: answer.email };
  },
};
