import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { DEFAULT_BRAINSTORM_TEMPLATE, DEFAULT_GENERATE_TEMPLATE } from '#lib/server/data';
import { runtime } from '#lib/server/runtime';

/** The story's editable fields, read fresh (the layout's copy can be older), and the defaults "Reset to default" restores. */
export const load: PageServerLoad = async ({ params, locals }) => {
  const story = await runtime().data.stories.get(locals.ownerId, Number(params.id));
  if (!story) error(404, 'Story not found');
  const { title, kicker, byline, lede, generate_template, brainstorm_template, user_name } = story;
  return {
    fields: { title, kicker, byline, lede, generate_template, brainstorm_template, user_name },
    defaults: { generate: DEFAULT_GENERATE_TEMPLATE, brainstorm: DEFAULT_BRAINSTORM_TEMPLATE },
  };
};
