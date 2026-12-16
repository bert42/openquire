import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { BLOG_DESCRIPTION, blogOf, DEFAULT_SOCIAL_IMAGE, hostedOr404 } from '#lib/server/hosted/index';

/**
 * The blog's list (hosted mode with a blog folder; 404 otherwise): public, so a visitor, a signed-in user and a suspended
 * account all read it. Newest first; posts dated after today are not listed.
 */
export const load: PageServerLoad = () => {
  const h = hostedOr404();
  const blog = blogOf(h.config);
  if (!blog) error(404, 'Not Found');
  return {
    posts: blog.posts().map(({ slug, title, description, date, minutes, icon }) => ({ slug, title, description, date, minutes, icon })),
    description: BLOG_DESCRIPTION,
    image: h.config.hosted.origin + DEFAULT_SOCIAL_IMAGE,
  };
};
