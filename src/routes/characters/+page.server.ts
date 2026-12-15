import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { UserError } from '#lib/server/data';
import { runtime } from '#lib/server/runtime';
import { starterPicture } from '#lib/server/starters/pictures';

/** The library, optionally filtered by one tag (case-insensitive), with the drafts still open, and the guide's progress for the next-step strip. */
export const load: PageServerLoad = async ({ url, locals }) => {
  const tag = url.searchParams.get('tag')?.trim() || null;
  const { data } = runtime();
  const [characters, starters, drafts, guide] = await Promise.all([
    data.characters.list(locals.ownerId),
    data.characters.starters(locals.ownerId),
    data.builder.openDrafts(locals.ownerId),
    data.guide.progress(locals.ownerId),
  ]);
  return { characters: tag ? characters.filter((c) => c.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) : characters, tag, starters, total: characters.length, drafts, guide };
};

/** The refusal of an action as a failure with a message (the forms show it). */
function refused(e: unknown, status = 400) {
  const error = e instanceof UserError ? e.message : 'Something went wrong.';
  return fail(e instanceof UserError ? e.status : status, { error });
}

export const actions: Actions = {
  /** Copies a starter character, with its portrait, into the library; answers with the new character's id and name. */
  addStarter: async ({ request, locals }) => {
    const slug = String((await request.formData()).get('slug') ?? '');
    try {
      const { data } = runtime();
      const id = await data.characters.addStarter(locals.ownerId, slug, starterPicture(slug));
      if (id === null) return fail(404, { error: 'That starter character is not on offer.', starter: slug });
      const character = await data.characters.get(locals.ownerId, id);
      return { ok: true, added: slug, character: { id, name: character?.name ?? '' } };
    } catch (e) {
      if (e instanceof UserError) return fail(e.status, { error: e.message, starter: slug });
      throw e;
    }
  },

  /** Imports a SillyTavern card (with its shrunk picture), optionally into a story's cast. */
  import: async ({ request, locals }) => {
    const form = await request.formData();
    const card = form.get('card');
    if (!(card instanceof File) || card.size === 0) return fail(400, { error: 'Choose a character card (.png or .json) first.' });
    const pictureFile = form.get('picture');
    const picture = pictureFile instanceof File && pictureFile.size > 0 ? { mime: pictureFile.type, bytes: new Uint8Array(await pictureFile.arrayBuffer()) } : null;
    const storyId = Number(form.get('storyId'));
    try {
      const result = await runtime().data.characters.importCard(locals.ownerId, new Uint8Array(await card.arrayBuffer()), picture, Number.isInteger(storyId) && storyId > 0 ? storyId : undefined);
      return { ok: true, ...result };
    } catch (e) {
      return refused(e);
    }
  },
};
