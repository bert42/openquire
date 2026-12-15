import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { UserError } from '#lib/server/data';
import { renderMarkdown } from '#lib/server/markdown';
import { failure } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';

/** The chapter's revisions, newest first, each with its text rendered. */
export const load: PageServerLoad = async ({ parent }) => {
  const { chapter } = await parent();
  const revisions = await runtime().data.chapters.revisions(chapter.id);
  return {
    revisions: revisions
      .reverse()
      .map((r) => ({ id: r.id, title: r.title, kind: r.kind, createdAt: r.created_at, html: renderMarkdown(r.body) })),
  };
};

export const actions: Actions = {
  /** Makes an old revision the chapter's text again (the current text is kept as a revision); the page then goes to the chapter. */
  restore: async ({ request, params, locals }) => {
    const rid = (await request.formData()).get('revision');
    try {
      if (typeof rid !== 'string' || !/^\d+$/.test(rid)) throw new UserError('Revision not found', 404);
      await runtime().data.chapters.restoreRevision(locals.ownerId, Number(params.id), Number(rid));
    } catch (e) {
      const f = failure(e);
      return fail(f.status, f.data);
    }
    return { ok: true, restored: true, toast: { message: 'Revision restored', category: 'success' as const } };
  },
};
