import type { Actions, PageServerLoad } from './$types';
import { runtime } from '#lib/server/runtime';
import { createStoryAction } from '#lib/server/story-form';

/**
 * The New story form: the user's library, offered as chips to pick the cast from, and the ids named by `?cast=` that
 * are in that library (in the order given, each once; anything else is ignored), which start picked.
 */
export const load: PageServerLoad = async ({ locals, url }) => {
  const library = await runtime().data.characters.list(locals.ownerId);
  const own = new Set(library.map((c) => c.id));
  const preselected = [...new Set(url.searchParams.getAll('cast').map(Number))].filter((id) => Number.isInteger(id) && own.has(id));
  return { library: library.map(({ id, name, pictureVersion }) => ({ id, name, pictureVersion })), preselected };
};

export const actions: Actions = { create: createStoryAction };
