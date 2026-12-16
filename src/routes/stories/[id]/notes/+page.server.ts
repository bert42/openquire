import { error, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { sectionState } from '#lib/server/notes/apply';
import { refuser } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';
import { suggestionScope, type NotesScope } from '#lib/results/scopes';
import { UserError } from '#lib/server/data';

const refuse = refuser<NotesScope>();

/** A field as a whole number, or null. */
function intOf(form: FormData, field: string): number | null {
  const n = Number(form.get(field));
  return Number.isInteger(n) ? n : null;
}

/** The story's suggestions screen: the notes, the newest run and the set it left, the history and the chapters. */
export const load: PageServerLoad = async ({ params, locals, depends }) => {
  depends('openquire:notes');
  const id = Number(params.id);
  const notes = Number.isInteger(id) ? await runtime().data.notes.state(locals.ownerId, id) : null;
  if (!notes) error(404, 'Story not found');
  // where each add goes, read off the notes as they are now (the card shows "under X" or "new section X")
  const where: Record<number, string> = {};
  for (const s of notes.suggestions) {
    if (s.op !== 'add') continue;
    const state = sectionState(notes.story.notes, s.section);
    where[s.id] = state === 'end' ? 'at the end' : state === 'found' ? `under ${s.section}` : `new section ${s.section}`;
  }
  return { notes, where };
};

export const actions: Actions = {
  /** Starts a run that reads one chapter; from any page, then lands on this screen. */
  suggest: async ({ request, params, locals }) => {
    const form = await request.formData();
    const chapter = intOf(form, 'chapter');
    if (chapter === null) return refuse(new UserError('Choose a chapter.', 400), 'run');
    const replace = form.get('replace') === '1';
    let storyId: number;
    try {
      storyId = (await runtime().data.notes.suggest(locals.ownerId, chapter, replace)).storyId;
    } catch (e) {
      return refuse(e, 'run');
    }
    // the run belongs to the chapter's story: land on that story's screen even when the form named another
    throw redirect(303, `/stories/${storyId}/notes`);
  },

  /** Starts a run that reads every chapter of the story. */
  distill: async ({ request, params, locals }) => {
    const form = await request.formData();
    const replace = form.get('replace') === '1';
    try {
      await runtime().data.notes.distill(locals.ownerId, Number(params.id), replace);
    } catch (e) {
      return refuse(e, 'run');
    }
    throw redirect(303, `/stories/${params.id}/notes`);
  },

  /** Applies one suggestion, with an edited new line when the form carries one. */
  apply: async ({ request, locals }) => {
    const form = await request.formData();
    const id = intOf(form, 'suggestion');
    if (id === null) return refuse(new UserError('Suggestion not found', 400), 'cards');
    const text = form.has('text') ? String(form.get('text')) : undefined;
    try {
      await runtime().data.notes.apply(locals.ownerId, id, text);
    } catch (e) {
      return refuse(e, suggestionScope(id));
    }
    return { scope: suggestionScope(id) };
  },

  /** Skips one suggestion. */
  skip: async ({ request, locals }) => {
    const form = await request.formData();
    const id = intOf(form, 'suggestion');
    if (id === null) return refuse(new UserError('Suggestion not found', 400), 'cards');
    try {
      await runtime().data.notes.skip(locals.ownerId, id);
    } catch (e) {
      return refuse(e, suggestionScope(id));
    }
    return { scope: suggestionScope(id) };
  },

  /** Applies every applicable suggestion of the shown set. */
  applyAll: async ({ params, locals }) => {
    try {
      const counts = await runtime().data.notes.applyAll(locals.ownerId, Number(params.id));
      return { ok: true, scope: 'cards' as const, ...counts };
    } catch (e) {
      return refuse(e, 'cards');
    }
  },

  /** Puts the notes back to a stored version. */
  restore: async ({ request, params, locals }) => {
    const form = await request.formData();
    const id = intOf(form, 'snapshot');
    if (id === null) return refuse(new UserError('Snapshot not found', 400), 'history');
    try {
      await runtime().data.notes.restore(locals.ownerId, id);
    } catch (e) {
      return refuse(e, 'history');
    }
    return { scope: 'history' as const };
  },
};
