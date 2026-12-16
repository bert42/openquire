import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { blogOf, hostedOr404, jsonLdScript, postImageUrl, postJsonLd, REPOSITORY_URL } from '#lib/server/hosted/index';

/**
 * One blog article (hosted mode with a blog folder; 404 otherwise, and for an unknown slug or a post dated after
 * today): public. With it come up to three other posts, the absolute address of its social picture and its JSON-LD.
 */
export const load: PageServerLoad = ({ locals, params }) => {
  const h = hostedOr404();
  const blog = blogOf(h.config);
  const post = blog?.post(params.slug) ?? null;
  if (!blog || !post) error(404, 'Not Found');
  const origin = h.config.hosted!.origin;
  return {
    post,
    others: blog.others(post.slug).map(({ slug, title, description, date, minutes, icon }) => ({ slug, title, description, date, minutes, icon })),
    origin,
    image: postImageUrl(post, origin),
    jsonLd: jsonLdScript(postJsonLd(post, origin, h.config.hosted!.operator.name)),
    signedIn: locals.account !== null,
    contact: h.config.hosted!.contact,
    repository: REPOSITORY_URL,
  };
};
