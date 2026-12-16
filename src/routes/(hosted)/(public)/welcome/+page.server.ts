import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { blogOf, hostedOr404 } from '#lib/server/hosted/index';

/**
 * The landing page (hosted mode only; 404 in local mode): public. A visitor who is already signed in goes on to the
 * Stories page. It says whether a free trial is offered and gives the three newest blog posts (none without a blog); the
 * site's address and the Blog link come with the public frame.
 */
export const load: PageServerLoad = ({ locals }) => {
  const h = hostedOr404();
  if (locals.account) redirect(303, '/');
  const posts = (blogOf(h.config)?.posts() ?? []).slice(0, 3).map(({ slug, title, description, date, minutes, icon }) => ({ slug, title, description, date, minutes, icon }));
  return { trial: h.config.hosted.trial !== null, posts };
};
