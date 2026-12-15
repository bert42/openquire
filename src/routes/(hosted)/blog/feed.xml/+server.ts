import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { blogOf, feedXml, hostedOr404 } from '#lib/server/hosted/index';

/** The blog's RSS 2.0 feed of the published posts (hosted mode with a blog; 404 otherwise). */
export const GET: RequestHandler = () => {
  const h = hostedOr404();
  const blog = blogOf(h.config);
  if (!blog) error(404, 'Not Found');
  return new Response(feedXml(h.config.hosted!.origin, blog.posts()), {
    headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'public, max-age=3600' },
  });
};
