import type { RequestHandler } from './$types';
import { UserError } from '#lib/server/data';
import { autosaveResponse } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';

/** Autosave of one sheet field (name, personality, looks, voice) or the tags (a JSON array): 204, or the refusal as text. */
export const POST: RequestHandler = ({ request, params, locals }) =>
  autosaveResponse(request, async (field, value) => {
    const id = Number(params.id);
    const data = runtime().data;
    if (field === 'name' || field === 'personality' || field === 'looks' || field === 'voice') return data.characters.saveField(locals.ownerId, id, field, value);
    if (field === 'tags') {
      let tags: unknown;
      try {
        tags = JSON.parse(value);
      } catch {
        throw new UserError('Tags must be a list.', 400);
      }
      if (!Array.isArray(tags) || tags.some((t) => typeof t !== 'string')) throw new UserError('Tags must be a list.', 400);
      await data.characters.setTags(locals.ownerId, id, tags as string[]);
      return;
    }
    throw new UserError('Unknown field.', 400);
  });
