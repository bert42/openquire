import { error, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { UserError, type Sheet } from '#lib/server/data';
import { refuser } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';
import type { NewCharacterScope } from '#lib/results/scopes';

const refuse = refuser<NewCharacterScope>();

/** A posted id as a whole number, or null (also for an absent or blank field). */
function intOf(form: FormData, field: string): number | null {
  const raw = form.get(field);
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) ? n : null;
}

/** A posted field as text, or ''. */
function textOf(form: FormData, field: string): string {
  const v = form.get(field);
  return typeof v === 'string' ? v : '';
}

/** The sheet as the author posted it, tags split on commas. */
function sheetOf(form: FormData): Sheet {
  return {
    name: textOf(form, 'name'),
    tags: textOf(form, 'tags')
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t.length > 0),
    personality: textOf(form, 'personality'),
    looks: textOf(form, 'looks'),
    voice: textOf(form, 'voice'),
  };
}

/** Whether the global writer has a connection and a model, so a draft can be started. */
async function writerConfigured(data: ReturnType<typeof runtime>['data']): Promise<boolean> {
  const settings = await data.writer.global();
  if (settings.model === null || settings.model === '') return false;
  return settings.connection_id !== null && (await data.connections.get(settings.connection_id)) !== null;
}

/**
 * The new-character page: the description box and, with a draft id, that draft with its run's state. Whether the writer
 * is configured decides the model controls, and the blank flag shows today's name form on the same page.
 */
export const load: PageServerLoad = async ({ url, locals }) => {
  const { data } = runtime();
  const draftId = url.searchParams.get('draft');
  const configured = await writerConfigured(data);
  const blank = url.searchParams.get('blank') === '1';
  if (draftId === null) return { draft: null, configured, blank };
  const id = Number(draftId);
  if (!Number.isInteger(id)) error(404, 'Draft not found');
  const draft = await data.builder.draft(locals.ownerId, id);
  if (!draft) error(404, 'Draft not found');
  return { draft, configured, blank };
};

export const actions: Actions = {
  /** Starts a draft from the description and lands on it. */
  draft: async ({ request, locals }) => {
    const form = await request.formData();
    const description = textOf(form, 'description');
    let result: { draftId: number; generationId: number };
    try {
      result = await runtime().data.builder.startSheet(locals.ownerId, description);
    } catch (e) {
      return refuse(e, 'draft', { description });
    }
    throw redirect(303, `/characters/new?draft=${result.draftId}`);
  },

  /** Drafts again on an existing draft, with the description as it is in the box now. */
  again: async ({ request, locals }) => {
    const form = await request.formData();
    const description = textOf(form, 'description');
    const draftId = intOf(form, 'draftId');
    if (draftId === null) return refuse(new UserError('Draft not found', 400), 'again', { description });
    let result: { draftId: number; generationId: number };
    try {
      result = await runtime().data.builder.startSheet(locals.ownerId, description, draftId);
    } catch (e) {
      return refuse(e, 'again', { description });
    }
    throw redirect(303, `/characters/new?draft=${result.draftId}`);
  },

  /** Creates the character from the edited sheet (or from a blank name) and opens her sheet, with the added confirmation. */
  create: async ({ request, locals }) => {
    const form = await request.formData();
    const draftId = intOf(form, 'draftId');
    const name = textOf(form, 'name');
    try {
      if (draftId !== null) {
        const id = await runtime().data.builder.createFromDraft(locals.ownerId, draftId, sheetOf(form));
        throw redirect(303, `/characters/${id}?added=1`);
      }
      const id = await runtime().data.characters.create(locals.ownerId, name);
      throw redirect(303, `/characters/${id}?added=1`);
    } catch (e) {
      return refuse(e, 'create', { name });
    }
  },

  /** Discards the draft, aborting its run first, and returns to the library. */
  discard: async ({ request, locals }) => {
    const form = await request.formData();
    const draftId = intOf(form, 'draftId');
    if (draftId === null) return refuse(new UserError('Draft not found', 400), 'discard');
    try {
      await runtime().data.builder.discardDraft(locals.ownerId, draftId);
    } catch (e) {
      return refuse(e, 'discard');
    }
    throw redirect(303, '/characters');
  },

  /** Stops the draft's live run and stays on the draft. */
  stop: async ({ request, locals }) => {
    const form = await request.formData();
    const draftId = intOf(form, 'draftId');
    if (draftId === null) return refuse(new UserError('Draft not found', 400), 'stop');
    try {
      await runtime().data.builder.stopDraft(locals.ownerId, draftId);
    } catch (e) {
      return refuse(e, 'stop');
    }
    throw redirect(303, `/characters/new?draft=${draftId}`);
  },
};
