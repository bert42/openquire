import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { blogHasPosts, hostedOr404, REPOSITORY_URL } from '#lib/server/hosted/index';

/**
 * The landing page (hosted mode only; 404 in local mode): public. A visitor who is already signed in goes on to the
 * Stories page. It says whether a free trial is offered, and gives the site's address for the link-preview tags.
 */
export const load: PageServerLoad = ({ locals }) => {
  const h = hostedOr404();
  if (locals.account) redirect(303, '/');
  return { trial: h.config.hosted!.trial !== null, blog: blogHasPosts(h.config), origin: h.config.hosted!.origin, contact: h.config.hosted!.contact, repository: REPOSITORY_URL };
};
