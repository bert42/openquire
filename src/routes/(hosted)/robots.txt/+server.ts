import type { RequestHandler } from './$types';
import { hostedOr404, robotsTxt } from '#lib/server/hosted/index';

/** The robots.txt allow-list (hosted mode only; 404 in local mode, where nothing is public). */
export const GET: RequestHandler = () => {
  const h = hostedOr404();
  return new Response(robotsTxt(h.config.hosted!.origin, h.config.hosted!.blogDir !== null), {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' },
  });
};
