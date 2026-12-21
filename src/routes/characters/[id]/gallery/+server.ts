import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { toUserError } from '#lib/server/data';
import { runtime } from '#lib/server/runtime';

/** Adds one picture to the character's gallery (form fields `picture` and an optional `thumb`) and answers its id. */
export const POST: RequestHandler = async ({ request, params, locals }) => {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) error(403, 'Cross-site request forbidden');
  const form = await request.formData();
  const picture = form.get('picture');
  if (!(picture instanceof File) || picture.size === 0) error(400, 'Choose a picture first.');
  const thumbFile = form.get('thumb');
  const thumb = thumbFile instanceof File && thumbFile.size > 0 ? new Uint8Array(await thumbFile.arrayBuffer()) : null;
  try {
    const id = await runtime().data.characters.addGalleryPicture(locals.ownerId, Number(params.id), new Uint8Array(await picture.arrayBuffer()), thumb);
    return json({ id });
  } catch (e) {
    const refusal = toUserError(e);
    if (refusal) error(refusal.status, refusal.message);
    throw e;
  }
};
