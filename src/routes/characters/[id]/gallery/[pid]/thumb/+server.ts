import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { runtime } from '#lib/server/runtime';

/** A gallery picture's thumb with its own stored type; falls back to the view picture when the row has no thumb. */
export const GET: RequestHandler = async ({ params, locals }) => {
  const id = Number(params.id);
  const pictureId = Number(params.pid);
  const picture = Number.isInteger(id) && Number.isInteger(pictureId) ? await runtime().data.characters.galleryPicture(locals.ownerId, id, pictureId, 'thumb') : null;
  if (!picture) error(404, 'Picture not found');
  return new Response(new Blob([Uint8Array.from(picture.bytes)], { type: picture.mime }), {
    headers: { 'content-type': picture.mime, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' },
  });
};
