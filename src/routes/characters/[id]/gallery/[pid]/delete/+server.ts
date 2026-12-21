import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { toUserError } from '#lib/server/data';
import { runtime } from '#lib/server/runtime';

/** Deletes one picture from the character's gallery; the portrait stays as it is. */
export const POST: RequestHandler = async ({ request, params, locals }) => {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) error(403, 'Cross-site request forbidden');
  try {
    await runtime().data.characters.removeGalleryPicture(locals.ownerId, Number(params.id), Number(params.pid));
    return json({ ok: true });
  } catch (e) {
    const refusal = toUserError(e);
    if (refusal) error(refusal.status, refusal.message);
    throw e;
  }
};
