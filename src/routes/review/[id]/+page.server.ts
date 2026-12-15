import { error } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { UserError } from '#lib/server/data';
import { refuse } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';

/**
 * The draft id of the page, or a 404 when it is not a number.
 * @param id the route parameter
 */
function draftId(id: string): number {
  if (!/^\d+$/.test(id)) throw new UserError('Draft not found', 404);
  return Number(id);
}

/**
 * A posted whole number, or null when it is missing or not a number.
 * @param form the posted form
 * @param name the field
 */
function intOf(form: FormData, name: string): number | null {
  const v = form.get(name);
  return typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : null;
}

/**
 * The posted text of a field ('' when missing).
 * @param form the posted form
 * @param name the field
 */
function textOf(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}

/**
 * The posted finding id and the scope its refusals show in: that finding's card, or the bar when the id is unusable.
 * @param form the posted form
 */
function findingOf(form: FormData): { id: number; scope: `finding-${number}` } | { id: null; scope: 'bar' } {
  const id = intOf(form, 'finding');
  return id !== null ? { id, scope: `finding-${id}` } : { id: null, scope: 'bar' };
}

/**
 * The posted rewrite id, or a 409 when it is unusable.
 * @param form the posted form
 */
function rewriteOf(form: FormData): number {
  const id = intOf(form, 'rewrite');
  if (id === null) throw new UserError('This rewrite is gone; reload the page', 409);
  return id;
}

/** Where an action that ends the review sends the page, and the toast shown there. */
type Leave = { ok: true; scope: 'bar'; location: string; notice: { message: string; category: 'success' } };

/**
 * The review screen of a draft; re-read after every change on the page ('openquire:review'). `?step=<id>` adds that
 * step's text rendered (the history's View).
 */
export const load: PageServerLoad = async ({ params, locals, depends, url }) => {
  depends('openquire:review');
  const data = runtime().data.review;
  const review = /^\d+$/.test(params.id) ? await data.state(locals.ownerId, Number(params.id)) : null;
  if (!review) error(404, 'Draft not found');
  const step = url.searchParams.get('step');
  const stepView = step !== null && /^\d+$/.test(step) ? await data.stepView(locals.ownerId, review.draft.id, Number(step)) : null;
  return { review, stepView };
};

export const actions: Actions = {
  /** Check / Check again: starts the editor's check of the current text; the page follows its stream to learn the end. */
  check: async ({ params, locals }) => {
    try {
      const { generationId } = await runtime().data.review.check(locals.ownerId, draftId(params.id));
      return { ok: true, scope: 'bar' as const, generationId };
    } catch (e) {
      return refuse(e, 'bar');
    }
  },

  /** Apply patch: puts the finding's patch into the text in place of its quote. */
  applyPatch: async ({ request, locals }) => {
    const finding = findingOf(await request.formData());
    try {
      if (finding.id === null) throw new UserError('This finding is gone; reload the page', 409);
      await runtime().data.review.applyPatch(locals.ownerId, finding.id);
    } catch (e) {
      return refuse(e, finding.scope);
    }
    return { ok: true, scope: finding.scope };
  },

  /** Keep as is (kept=1) or Report again (kept=0). */
  keep: async ({ request, locals }) => {
    const form = await request.formData();
    const finding = findingOf(form);
    try {
      if (finding.id === null) throw new UserError('This finding is gone; reload the page', 409);
      const kept = form.get('kept');
      if (kept !== '1' && kept !== '0') throw new UserError('Kept must be 1 or 0.', 400);
      await runtime().data.review.setKept(locals.ownerId, finding.id, kept === '1');
    } catch (e) {
      return refuse(e, finding.scope);
    }
    return { ok: true, scope: finding.scope };
  },

  /** Rewrite with writer: starts the writer's rewrite of paragraphs from..to (and the finding it came from, if any). */
  rewrite: async ({ params, request, locals }) => {
    const form = await request.formData();
    try {
      const from = intOf(form, 'from');
      const to = intOf(form, 'to');
      if (from === null || to === null) throw new UserError('Choose at least one paragraph to rewrite.', 400);
      const findingId = intOf(form, 'finding');
      const { generationId } = await runtime().data.review.startRewrite(locals.ownerId, draftId(params.id), {
        from,
        to,
        instruction: textOf(form, 'instruction'),
        ...(findingId !== null ? { findingId } : {}),
      });
      return { ok: true, scope: 'rewrite' as const, generationId };
    } catch (e) {
      return refuse(e, 'rewrite');
    }
  },

  /** Use this: puts the finished rewrite into the text. */
  useRewrite: async ({ request, locals }) => {
    const form = await request.formData();
    try {
      await runtime().data.review.useRewrite(locals.ownerId, rewriteOf(form));
    } catch (e) {
      return refuse(e, 'rewrite');
    }
    return { ok: true, scope: 'rewrite' as const };
  },

  /** Discard: drops the rewrite (stopping the writer if it still writes); the text stays. */
  discardRewrite: async ({ request, locals }) => {
    const form = await request.formData();
    try {
      await runtime().data.review.discardRewrite(locals.ownerId, rewriteOf(form));
    } catch (e) {
      return refuse(e, 'rewrite');
    }
    return { ok: true, scope: 'rewrite' as const };
  },

  /**
   * Try again: discards the rewrite, then starts the same run anew with the posted instruction (waiting for a writer
   * that still streams to stop first). A refusal carries the run and the instruction, so the page can offer them again
   * when the old rewrite is already gone.
   */
  retryRewrite: async ({ params, request, locals }) => {
    const form = await request.formData();
    const instruction = textOf(form, 'instruction');
    const data = runtime().data.review;
    const before = /^\d+$/.test(params.id) ? ((await data.state(locals.ownerId, Number(params.id)))?.rewrite ?? null) : null;
    try {
      const { generationId } = await data.retryRewrite(locals.ownerId, rewriteOf(form), instruction);
      return { ok: true, scope: 'rewrite' as const, generationId };
    } catch (e) {
      return refuse(e, 'rewrite', before ? { from: before.from, to: before.to, instruction, finding: before.findingId } : {});
    }
  },

  /** Accept chapter: the draft becomes the story's next chapter; the page then goes to the story with the notice. */
  accept: async ({ params, locals }) => {
    try {
      const { chapterId, position, storyId } = await runtime().data.review.accept(locals.ownerId, draftId(params.id));
      return { ok: true, scope: 'bar', location: `/stories/${storyId}?offer=${chapterId}`, notice: { message: `Chapter ${position} accepted`, category: 'success' } } satisfies Leave;
    } catch (e) {
      return refuse(e, 'bar');
    }
  },

  /**
   * Save to chapter: the rework's text becomes the chapter's (a new revision); the page then goes to the chapter. A
   * chapter changed since the rework started is refused with code 'chapter-changed' unless overwrite=1 is posted.
   */
  saveRework: async ({ params, request, locals }) => {
    const form = await request.formData();
    try {
      const { chapterId, position } = await runtime().data.review.saveRework(locals.ownerId, draftId(params.id), form.get('overwrite') === '1');
      return { ok: true, scope: 'bar', location: `/chapters/${chapterId}?offer=${chapterId}`, notice: { message: `Chapter ${position} saved`, category: 'success' } } satisfies Leave;
    } catch (e) {
      return refuse(e, 'bar');
    }
  },

  /** Discard rework: deletes the rework and its history; the chapter stays as it is, and the page goes back to it. */
  discardRework: async ({ params, locals }) => {
    try {
      const { chapterId } = await runtime().data.review.discardRework(locals.ownerId, draftId(params.id));
      return { ok: true, scope: 'bar', location: `/chapters/${chapterId}`, notice: { message: 'Rework discarded', category: 'success' } } satisfies Leave;
    } catch (e) {
      return refuse(e, 'bar');
    }
  },

  /** Go back to this: returns the text to an earlier step (a new step; the current text stays in the history). */
  back: async ({ params, request, locals }) => {
    const form = await request.formData();
    try {
      const step = intOf(form, 'step');
      if (step === null) throw new UserError('Step not found', 404);
      await runtime().data.review.goBack(locals.ownerId, draftId(params.id), step);
    } catch (e) {
      return refuse(e, 'history');
    }
    return { ok: true, scope: 'history' as const };
  },
};
