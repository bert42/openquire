import { error } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';
import { runtime } from '#lib/server/runtime';

/**
 * The chapter of the URL, its story (404 unless the requester owns it), its open rework (or null) and the story's
 * storyline (each chapter flagged when it has an open rework), for the chapter and revisions pages. Re-read when
 * 'openquire:chapter' is invalidated (after the chapter text is saved).
 */
export const load: LayoutServerLoad = async ({ params, locals, depends }) => {
  depends('openquire:chapter');
  const { data } = runtime();
  const chapter = /^\d+$/.test(params.id) ? await data.chapters.get(Number(params.id)) : null;
  const story = chapter ? await data.stories.get(locals.ownerId, chapter.story_id) : null;
  if (!chapter || !story) error(404, 'Chapter not found');
  const [chapters, reworking, rework] = await Promise.all([data.chapters.list(story.id), data.review.reworking(story.id), data.review.reworkOf(locals.ownerId, chapter.id)]);
  return {
    story: { id: story.id, title: story.title },
    chapter: { id: chapter.id, title: chapter.title, body: chapter.body, position: chapter.position },
    rework,
    chapters: chapters.map((c) => ({ id: c.id, title: c.title, rework: reworking.includes(c.id) })),
  };
};
