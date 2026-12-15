import type { PageServerLoad } from './$types';
import { runtime } from '#lib/server/runtime';

/** The Stories page: one card per story, newest work first, and how far the getting-started guide has got. */
export const load: PageServerLoad = async ({ locals }) => {
  const data = runtime().data;
  const [cards, guide] = await Promise.all([data.stories.cards(locals.ownerId), data.guide.progress(locals.ownerId)]);
  return { cards, guide };
};
