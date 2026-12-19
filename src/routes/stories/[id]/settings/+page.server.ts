import { error } from '@sveltejs/kit';
import { redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { DEFAULT_BRAINSTORM_TEMPLATE, DEFAULT_GENERATE_TEMPLATE } from '#lib/server/data';
import { refuser } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';
import type { StorySettingsScope } from '#lib/results/scopes';

const refuse = refuser<StorySettingsScope>();

/** A posted candidate id, or null. */
function draftIdOf(form: FormData): number | null {
  const raw = form.get('draftId');
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) ? n : null;
}

/**
 * The story's editable fields, read fresh (the layout's copy can be older), the defaults "Reset to default" restores,
 * the story picture's state (no bytes) and the story's card as the Stories page draws it (for the preview; null when it could not be read).
 */
export const load: PageServerLoad = async ({ params, locals }) => {
  const story = await runtime().data.stories.get(locals.ownerId, Number(params.id));
  if (!story) error(404, 'Story not found');
  const { title, kicker, byline, lede, generate_template, brainstorm_template, user_name } = story;
  // The card is only the preview's: when it cannot be read the page still opens, without the preview.
  const [pictures, card] = await Promise.all([
    runtime().data.storyPictures.state(locals.ownerId, story.id),
    runtime()
      .data.stories.card(locals.ownerId, story.id)
      .catch(() => null),
  ]);
  return {
    pictures,
    card,
    fields: { title, kicker, byline, lede, generate_template, brainstorm_template, user_name },
    defaults: { generate: DEFAULT_GENERATE_TEMPLATE, brainstorm: DEFAULT_BRAINSTORM_TEMPLATE },
  };
};

export const actions: Actions = {
  /** Replaces the story picture's candidate and starts a new one: the co-author writes a scene, then it is painted. */
  makePicture: async ({ params, locals }) => {
    try {
      await runtime().data.storyPictures.start(locals.ownerId, Number(params.id));
    } catch (e) {
      return refuse(e, 'picture');
    }
    throw redirect(303, `/stories/${params.id}/settings`);
  },

  /** Stops the candidate's live run, keeping the candidate. */
  stopPicture: async ({ params, request, locals }) => {
    const draftId = draftIdOf(await request.formData());
    if (draftId === null) error(404, 'Story picture not found');
    try {
      await runtime().data.storyPictures.stop(locals.ownerId, draftId);
    } catch (e) {
      return refuse(e, 'picture');
    }
    throw redirect(303, `/stories/${params.id}/settings`);
  },

  /** Discards the candidate, stopping a live run first; the kept picture stays. */
  discardPicture: async ({ params, request, locals }) => {
    const draftId = draftIdOf(await request.formData());
    if (draftId === null) error(404, 'Story picture not found');
    try {
      await runtime().data.storyPictures.discard(locals.ownerId, draftId);
    } catch (e) {
      return refuse(e, 'picture');
    }
    throw redirect(303, `/stories/${params.id}/settings`);
  },

  /** Delete story: removes the story and everything in it for good, then goes to the Stories page. */
  deleteStory: async ({ params, locals }) => {
    try {
      await runtime().data.stories.remove(locals.ownerId, Number(params.id));
    } catch (e) {
      return refuse(e, 'delete');
    }
    throw redirect(303, '/');
  },
};
