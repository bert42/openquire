import { error } from '@sveltejs/kit';
import { readFileSync } from 'node:fs';
import type { RequestHandler } from './$types';
import { blogOf, hostedOr404 } from '#lib/server/hosted/index';

/**
 * A blog picture from the folder's images/ (hosted mode with a blog; 404 otherwise). The name must pass the picture
 * name rule and the file must really be inside images/ (blogOf(...).image checks both), so no address reaches
 * anything else. Cached by browsers and proxies for a day.
 */
export const GET: RequestHandler = ({ params }) => {
  const h = hostedOr404();
  const found = blogOf(h.config)?.image(params.file) ?? null;
  if (!found) error(404, 'Not Found');
  return new Response(readFileSync(found.path), {
    headers: { 'content-type': found.type, 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' },
  });
};
