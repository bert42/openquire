import { error, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { UserError, type FieldProposal } from '#lib/server/data';
import { refuser } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';
import type { CharacterScope } from '#lib/results/scopes';

const refuse = refuser<CharacterScope>();

/** The fields a proposal can change; the name is never one. */
const FIELDS: FieldProposal['field'][] = ['tags', 'personality', 'looks', 'voice'];

/** A posted draft id, or null. */
function draftIdOf(form: FormData): number | null {
  const raw = form.get('draftId');
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) ? n : null;
}

/** The sheet, its tag suggestions, whether the writer is set up, its open expansion, its pictures, its gallery and whether she was just added (?added=1). */
export const load: PageServerLoad = async ({ params, locals, url }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id)) error(404, 'Character not found');
  const { data } = runtime();
  const character = await data.characters.get(locals.ownerId, id);
  if (!character) error(404, 'Character not found');
  const writer = await data.writer.global();
  const connection = writer.connection_id === null ? null : await data.connections.get(writer.connection_id);
  return {
    character,
    suggestions: await data.characters.allTags(locals.ownerId),
    dropped: url.searchParams.get('dropped') === '1',
    added: url.searchParams.get('added') === '1',
    expansion: await data.builder.expansion(locals.ownerId, id),
    pictures: await data.pictures.state(locals.ownerId, id),
    gallery: await data.characters.gallery(locals.ownerId, id),
    configured: writer.model !== null && connection !== null,
  };
};

export const actions: Actions = {
  /** Deletes the character (cast rows and points of view follow) and returns to the library; one that is gone answers 404. */
  delete: async ({ params, locals }) => {
    try {
      await runtime().data.characters.remove(locals.ownerId, Number(params.id));
    } catch (e) {
      if (e instanceof UserError) error(e.status, e.message);
      throw e;
    }
    throw redirect(303, '/characters');
  },

  /** Asks the writer for an expansion; it replaces any open expansion draft for the character. */
  expand: async ({ params, request, locals }) => {
    const form = await request.formData();
    const note = String(form.get('note') ?? '');
    try {
      await runtime().data.builder.startExpansion(locals.ownerId, Number(params.id), note);
    } catch (e) {
      return refuse(e, 'expand', { note });
    }
    throw redirect(303, `/characters/${params.id}`);
  },

  /** Writes the chosen proposals to the sheet and removes the draft. */
  applyExpansion: async ({ params, request, locals }) => {
    const form = await request.formData();
    const draftId = draftIdOf(form);
    if (draftId === null) error(404, 'Draft not found');
    const use = FIELDS.filter((field) => form.get(`use-${field}`) === 'use');
    try {
      await runtime().data.builder.applyExpansion(locals.ownerId, draftId, use);
    } catch (e) {
      return refuse(e, 'applyExpansion');
    }
    throw redirect(303, `/characters/${params.id}`);
  },

  /** Discards the open expansion, leaving the sheet untouched. */
  discardExpansion: async ({ params, request, locals }) => {
    const form = await request.formData();
    const draftId = draftIdOf(form);
    if (draftId === null) error(404, 'Draft not found');
    try {
      await runtime().data.builder.discardDraft(locals.ownerId, draftId);
    } catch (e) {
      return refuse(e, 'discardExpansion');
    }
    throw redirect(303, `/characters/${params.id}`);
  },

  /** Stops a running expansion, keeping the draft and its note. */
  stopExpansion: async ({ params, request, locals }) => {
    const form = await request.formData();
    const draftId = draftIdOf(form);
    if (draftId === null) error(404, 'Draft not found');
    try {
      await runtime().data.builder.stopDraft(locals.ownerId, draftId);
    } catch (e) {
      return refuse(e, 'stopExpansion');
    }
    throw redirect(303, `/characters/${params.id}`);
  },

  /** Replaces the picture candidate and starts making a new one, from the prompt as the author left it in the window. */
  generatePicture: async ({ params, request, locals }) => {
    const typed = (await request.formData()).get('prompt');
    try {
      await runtime().data.pictures.generate(locals.ownerId, Number(params.id), typeof typed === 'string' ? typed : undefined);
    } catch (e) {
      return refuse(e, 'picture');
    }
    throw redirect(303, `/characters/${params.id}`);
  },

  /** Discards the picture candidate, aborting a live run. */
  discardPicture: async ({ params, request, locals }) => {
    const form = await request.formData();
    const draftId = draftIdOf(form);
    if (draftId === null) error(404, 'Picture draft not found');
    try {
      await runtime().data.pictures.discard(locals.ownerId, draftId);
    } catch (e) {
      return refuse(e, 'picture');
    }
    throw redirect(303, `/characters/${params.id}`);
  },

  /** Stops a live picture run, keeping the candidate and its prompt. */
  stopPicture: async ({ params, request, locals }) => {
    const form = await request.formData();
    const draftId = draftIdOf(form);
    if (draftId === null) error(404, 'Picture draft not found');
    try {
      await runtime().data.pictures.stop(locals.ownerId, draftId);
    } catch (e) {
      return refuse(e, 'picture');
    }
    throw redirect(303, `/characters/${params.id}`);
  },
};
