import type { RequestHandler } from './$types';
import { runtime } from '#lib/server/runtime';
import { UserError } from '#lib/server/data';
import { autosaveResponse } from '#lib/server/respond';

/** Autosave of a thread's question or guide box: 204, or the refusal as plain text (409 once the thread was accepted). */
export const POST: RequestHandler = ({ request, params }) =>
  autosaveResponse(request, (field, value) => {
    const { workbench } = runtime().data;
    const id = Number(params.id);
    if (field === 'question') return workbench.setQuestion(id, value);
    if (field === 'guide') return workbench.setGuide(id, value);
    throw new UserError(`Unknown thread field: ${field}`, 400);
  });
