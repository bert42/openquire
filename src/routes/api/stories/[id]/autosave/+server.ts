import type { RequestHandler } from './$types';
import { runtime } from '#lib/server/runtime';
import { autosaveResponse } from '#lib/server/respond';

/** Autosave of one story field (notes, idea pad, titles, instructions, …): 204, or the refusal as plain text. */
export const POST: RequestHandler = ({ request, params, locals }) =>
  autosaveResponse(request, (field, value) => runtime().data.stories.saveField(locals.ownerId, Number(params.id), field, value));
