import type { Actions, PageServerLoad } from './$types';
import { runtime } from '#lib/server/runtime';
import { createStoryAction } from '#lib/server/story-form';

/** The New story form: the user's library, offered as chips to pick the cast from. */
export const load: PageServerLoad = async ({ locals }) => {
  const library = await runtime().data.characters.list(locals.ownerId);
  return { library: library.map(({ id, name, pictureVersion }) => ({ id, name, pictureVersion })) };
};

export const actions: Actions = { create: createStoryAction };
