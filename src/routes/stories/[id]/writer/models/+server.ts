import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { runtime } from '#lib/server/runtime';

/**
 * The models of a connection, alphabetical, as JSON (`?connection=<id>`; none or a non-number means no connection).
 * A listing that failed answers 502 with `{ warning }` so the form can show why the list is empty.
 */
export const GET: RequestHandler = async ({ params, url, locals }) => {
  const { data } = runtime();
  if (!(await data.stories.get(locals.ownerId, Number(params.id)))) error(404, 'Story not found');
  const text = (url.searchParams.get('connection') ?? '').trim();
  const { models, warning } = await data.connections.models(/^\d+$/.test(text) && Number(text) > 0 ? Number(text) : null);
  return warning ? json({ warning }, { status: 502 }) : json(models);
};
