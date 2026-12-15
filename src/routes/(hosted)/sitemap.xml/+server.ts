import type { RequestHandler } from './$types';
import { blogOf, hostedOr404, sitemapXml } from '#lib/server/hosted/index';

/** The sitemap of the public pages and, with a blog, its list and published posts (hosted mode only; 404 in local mode). */
export const GET: RequestHandler = () => {
  const h = hostedOr404();
  const blog = blogOf(h.config);
  return new Response(sitemapXml(h.config.hosted!.origin, blog && blog.posts().length > 0 ? blog.posts() : null), {
    headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' },
  });
};
