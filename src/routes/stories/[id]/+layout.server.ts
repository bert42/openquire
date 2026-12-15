import { error } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';
import { runtime } from '#lib/server/runtime';

/**
 * The story of the URL for its owner (404 otherwise) and its cast and point of view: what the left column and the
 * trail show.
 * Pages that edit the story's own fields load them themselves; this data can be older than the last autosave until
 * 'openquire:story' is invalidated.
 */
export const load: LayoutServerLoad = async ({ params, locals, depends }) => {
  depends('openquire:story');
  const { data } = runtime();
  const id = Number(params.id);
  const story = Number.isInteger(id) ? await data.stories.get(locals.ownerId, id) : null;
  if (!story) error(404, 'Story not found');
  return { story, cast: await data.cast.list(locals.ownerId, id) };
};
