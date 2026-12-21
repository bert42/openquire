import type { RequestHandler } from './$types';
import { UserError } from '#lib/server/data';
import { runtime } from '#lib/server/runtime';
import { autosaveResponse } from '#lib/server/respond';

/** Autosave of a chapter's text (field "body") or its summary (field "summary"): 204, or the refusal as plain text. */
export const POST: RequestHandler = ({ request, params, locals }) =>
  autosaveResponse(request, async (field, value) => {
    if (field === 'summary') {
      await runtime().data.summaries.save(locals.ownerId, Number(params.id), value);
      return;
    }
    if (field !== 'body') throw new UserError(`Unknown chapter field: ${field}`, 400);
    await runtime().data.chapters.save(locals.ownerId, Number(params.id), value);
  });
