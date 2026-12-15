import type { RequestHandler } from './$types';
import { UserError } from '#lib/server/data';
import { autosaveResponse } from '#lib/server/respond';
import { runtime } from '#lib/server/runtime';

/** Autosave of a cast member's "In this story" text (field `layer`): 204, or the refusal as plain text. */
export const POST: RequestHandler = ({ request, params, locals }) =>
  autosaveResponse(request, async (field, value) => {
    if (field !== 'layer') throw new UserError('Unknown field.', 400);
    await runtime().data.cast.setLayer(locals.ownerId, Number(params.id), Number(params.character), value);
  });
