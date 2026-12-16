import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { blogOf, hostedOr404, REPOSITORY_URL } from '#lib/server/hosted/index';

/**
 * The landing page (hosted mode only; 404 in local mode): public. A visitor who is already signed in goes on to the
 * Stories page. It says whether a free trial is offered, gives the site's address for the link-preview tags, and the
 * three newest blog posts (none without a blog), which also decide whether the page links the blog.
 */
export const load: PageServerLoad = ({ locals }) => {
  const h = hostedOr404();
  if (locals.account) redirect(303, '/');
  const posts = (blogOf(h.config)?.posts() ?? []).slice(0, 3).map(({ slug, title, description, date, minutes, icon }) => ({ slug, title, description, date, minutes, icon }));
  return { trial: h.config.hosted!.trial !== null, blog: posts.length > 0, posts, origin: h.config.hosted!.origin, contact: h.config.hosted!.contact, repository: REPOSITORY_URL };
};
