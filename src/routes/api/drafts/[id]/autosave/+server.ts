import type { RequestHandler } from './$types';
import { runtime } from '#lib/server/runtime';
import { UserError } from '#lib/server/data';
import { autosaveResponse } from '#lib/server/respond';

/**
 * The posted base token ("<id>.<rev>", or "0" for a draft with no step yet), or null when it is missing or malformed.
 * @param v the posted value
 */
function baseOf(v: FormDataEntryValue | null): string | null {
  return typeof v === 'string' && /^(0|\d+\.\d+)$/.test(v) ? v : null;
}

/**
 * Autosave of a hand edit of the requester's draft (the workbench's edit box and the review screen's hand edit): 200
 * with `{ base }` (the base token after the save, "<id>.<rev>", which the box sends with its next save), or the refusal as plain
 * text (404 unless the draft is the requester's; 409 when accepted, being written, or changed elsewhere since `base`,
 * which a post without one counts as).
 */
export const POST: RequestHandler = ({ request, params, locals }) =>
  autosaveResponse(request, (field, value, form) => {
    if (field !== 'text') throw new UserError(`Unknown draft field: ${field}`, 400);
    if (!/^\d+$/.test(params.id)) throw new UserError('Draft not found', 404);
    const base = form.get('base');
    return runtime().data.review.saveText(locals.ownerId, Number(params.id), value, baseOf(base));
  });
