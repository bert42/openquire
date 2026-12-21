import { redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { UserError } from '#lib/server/data';
import { renderMarkdown } from '#lib/server/markdown';
import { refuser, noticed } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';
import type { ChapterScope } from '#lib/results/scopes';

const refuse = refuser<ChapterScope>();

/**
 * The chapter id of the page, or a 404 when it is not a number.
 * @param id the route parameter
 */
function chapterId(id: string): number {
  if (!/^\d+$/.test(id)) throw new UserError('Chapter not found', 404);
  return Number(id);
}

/**
 * The chapter text rendered for the read view, whether the page is in edit mode (?edit=1; never while a rework is
 * open, so the two texts cannot drift apart), and the chapter's summary with its newest run.
 */
export const load: PageServerLoad = async ({ parent, url, locals }) => {
  const { chapter, rework, story } = await parent();
  const from = Number(url.searchParams.get('offer'));
  const offer = Number.isInteger(from) && from > 0 ? await runtime().data.notes.offer(locals.ownerId, story.id, from) : null;
  const summary = await runtime().data.summaries.forChapter(locals.ownerId, chapter.id);
  return { html: renderMarkdown(chapter.body), editing: url.searchParams.get('edit') === '1' && rework === null, offer, summary };
};

export const actions: Actions = {
  /** Write summary / Write again: asks the editor for this chapter's summary; the page follows the run. */
  writeSummary: async ({ params, locals }) => {
    try {
      await runtime().data.summaries.write(locals.ownerId, chapterId(params.id));
    } catch (e) {
      return refuse(e, 'summary');
    }
    return { ok: true as const, scope: 'summary' as const };
  },

  /** Rework: opens a working copy of the chapter (or the open one) and goes to its review screen. */
  rework: async ({ params, locals }) => {
    let draftId: number;
    try {
      ({ draftId } = await runtime().data.review.openRework(locals.ownerId, chapterId(params.id)));
    } catch (e) {
      return refuse(e, 'rework');
    }
    redirect(303, `/review/${draftId}`);
  },

  /**
   * Editor check: opens a working copy of the chapter like Rework (the editor reads a draft, and what it finds is
   * fixed there), and goes to its review screen with ?check=1, which starts the check as the screen opens.
   */
  check: async ({ params, locals }) => {
    let draftId: number;
    try {
      ({ draftId } = await runtime().data.review.openRework(locals.ownerId, chapterId(params.id)));
    } catch (e) {
      return refuse(e, 'rework');
    }
    redirect(303, `/review/${draftId}?check=1`);
  },

  /**
   * Delete: moves the chapter to the story's trash (an open rework goes with it) and goes to the trash, where it can be
   * restored.
   */
  delete: async ({ params, locals }) => {
    let storyId: number;
    try {
      const { data } = runtime();
      const chapter = await data.chapters.get(chapterId(params.id));
      const story = chapter ? await data.stories.get(locals.ownerId, chapter.story_id) : null;
      if (!chapter || !story) throw new UserError('Chapter not found', 404);
      await data.chapters.remove(chapter.id);
      storyId = story.id;
    } catch (e) {
      return refuse(e, 'rework');
    }
    redirect(303, `/stories/${storyId}/trash`);
  },

  /** Discard (the Rework in progress callout): deletes the open rework and its history; the chapter stays as it is. */
  discardRework: async ({ params, locals }) => {
    try {
      const data = runtime().data.review;
      const open = await data.reworkOf(locals.ownerId, chapterId(params.id));
      if (!open) throw new UserError('This rework is gone; reload the page', 409);
      await data.discardRework(locals.ownerId, open.draftId);
    } catch (e) {
      return refuse(e, 'rework');
    }
    return noticed('Rework discarded', { scope: 'rework' as const });
  },
};
