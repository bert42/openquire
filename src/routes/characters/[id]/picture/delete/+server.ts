import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { toUserError } from '#lib/server/data';
import { runtime } from '#lib/server/runtime';

/** Removes the picture (version returns to 0, the initial shows). */
export const POST: RequestHandler = async ({ request, params, locals }) => {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) error(403, 'Cross-site request forbidden');
  try {
    return json({ version: await runtime().data.characters.setPicture(locals.ownerId, Number(params.id), null) });
  } catch (e) {
    const refusal = toUserError(e);
    if (refusal) error(refusal.status, refusal.message);
    throw e;
  }
};
