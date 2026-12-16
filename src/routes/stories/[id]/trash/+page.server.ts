import type { Actions, PageServerLoad } from './$types';
import { latestAcceptedId } from '#lib/server/data';
import { refuser } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';
import { chapterOfStory } from '../chapter';
import type { TrashScope } from '#lib/results/scopes';

const refuse = refuser<TrashScope>();

/** The story's deleted chapters (most recent first) and its storyline. */
export const load: PageServerLoad = async ({ parent }) => {
  const { story } = await parent();
  const { data } = runtime();
  const [trashed, chapters] = await Promise.all([data.chapters.trashed(story.id), data.chapters.list(story.id)]);
  return {
    trashed: trashed.map((c) => ({ id: c.id, title: c.title, deletedAt: c.deleted_at ?? '' })),
    chapters: chapters.map((c) => ({ id: c.id, title: c.title })),
    latestId: latestAcceptedId(chapters) ?? null,
  };
};

export const actions: Actions = {
  /** Brings a deleted chapter back at the end of the story. */
  restore: async ({ request, params, locals }) => {
    try {
      await runtime().data.chapters.restore(await chapterOfStory(locals.ownerId, params.id, (await request.formData()).get('id')));
    } catch (e) {
      return refuse(e, 'trash');
    }
    return { ok: true };
  },
};
