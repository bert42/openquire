import type { RequestHandler } from './$types';
import { runtime } from '#lib/server/runtime';
import { autosaveResponse } from '#lib/server/respond';

/** Autosave of one planned card field (title or beats): 204, or the refusal as plain text. */
export const POST: RequestHandler = ({ request, params, locals }) =>
  autosaveResponse(request, (field, value) => runtime().data.plan.saveChapter(locals.ownerId, Number(params.id), field, value));
