import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { toUserError } from '#lib/server/data';
import { runtime } from '#lib/server/runtime';

/** The picture with its stored type; URLs carry ?v=version, so it is cached privately and forever. */
export const GET: RequestHandler = async ({ params, locals }) => {
  const id = Number(params.id);
  const picture = Number.isInteger(id) ? await runtime().data.characters.picture(locals.ownerId, id) : null;
  if (!picture) error(404, 'Picture not found');
  return new Response(new Blob([Uint8Array.from(picture.bytes)], { type: picture.mime }), {
    headers: { 'content-type': picture.mime, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' },
  });
};

/** Uploads a picture (the type is decided by its bytes), optionally from a gallery picture id, and answers the new version. */
export const POST: RequestHandler = async ({ request, params, locals }) => {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) error(403, 'Cross-site request forbidden');
  const form = await request.formData();
  const file = form.get('picture');
  if (!(file instanceof File) || file.size === 0) error(400, 'Choose a picture first.');
  const rawGallery = form.get('gallery_id');
  let galleryId: number | undefined;
  if (rawGallery !== null) {
    if (typeof rawGallery !== 'string' || !/^\d+$/.test(rawGallery.trim()) || Number(rawGallery) < 1) error(400, 'The gallery picture number must be a whole number.');
    galleryId = Number(rawGallery);
  }
  try {
    const version = await runtime().data.characters.setPicture(locals.ownerId, Number(params.id), { mime: file.type, bytes: new Uint8Array(await file.arrayBuffer()) }, galleryId);
    return json({ version });
  } catch (e) {
    const refusal = toUserError(e);
    if (refusal) error(refusal.status, refusal.message);
    throw e;
  }
};
