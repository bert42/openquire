import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { runtime } from '#lib/server/runtime';
import { starterPicture } from '#lib/server/starters/pictures';

/** A starter character's portrait (the same for everyone; cached for a day), only while that starter is offered here. */
export const GET: RequestHandler = async ({ params }) => {
  const picture = (await runtime().data.characters.starterOffered(params.slug)) ? starterPicture(params.slug) : null;
  if (!picture) error(404, 'Picture not found');
  return new Response(new Blob([Uint8Array.from(picture.bytes)], { type: picture.mime }), {
    headers: { 'content-type': picture.mime, 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' },
  });
};
